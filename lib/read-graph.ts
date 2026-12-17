import { createHash } from "node:crypto";
import type { Pool } from "pg";

// Separate the two UTF-8 strings with a byte PostgreSQL text cannot contain.
// This version changes on a hidden edit through any writer, even at equal timestamps.
const nodeVersion = "encode(sha256(convert_to(body, 'UTF8') || decode('00', 'hex') || convert_to(raw, 'UTF8')), 'base64')";

const edgeVersion = "encode(sha256(convert_to(why, 'UTF8')), 'base64')";

// Use the same whitespace as the browser's /^\s*contradicts\s*:\s*\S/i,
// independent of database locale, even if the prefix extends beyond the preview.
const spaces = "\u0009-\u000d \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
const conflictPattern = `^[${spaces}]*contradicts[${spaces}]*:[${spaces}]*[^${spaces}]`;

export async function readGraphDetail(db: Pick<Pool, "query">, kind: "node" | "edge", id: string) {
  const sql = kind === "node"
    ? `select id, body, raw, ${nodeVersion} as revision from nodes where id = $1`
    : `select id, why, ${edgeVersion} as revision from edges where id = $1`;
  const { rows } = await db.query(sql, [id]);
  return rows[0] ?? null;
}

// Small stories whose two layers are identical have no hidden text.
// Keep their original shape and complete reasons without extra metadata.
// Large UTF-8 values can bypass a full character count (at most four bytes per character).
// One extra character lets a tooltip distinguish a complete body from a preview.
const snapshotSql = `
    -- One snapshot prevents a concurrent save from returning a link without its node.
    -- Keep UTC millisecond dates, including for sessions in other zones.
    select row_to_json(graph)::text as graph
    from (
      select array(
        select case when $1 and (octet_length(body) > 480 or length(body) > 120 or body collate "C" <> raw)
          then (select row_to_json(p) from (
            select id, type, title, left(body, 121) as body, ${nodeVersion} as revision, created_at
          ) p)
          else row_to_json(n)
        end
        from (
          select id, type, title, body, raw,
            to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at
          from nodes order by nodes.created_at, id
        ) n
      ) as nodes, array(
        select case when $1 and (octet_length(why) > 960 or length(why) > 240)
          then (select row_to_json(p) from (
            select id, source, target, left(why, 240) as why, ${edgeVersion} as revision,
              why collate "C" ~* $2 as conflict, created_at
          ) p)
          else row_to_json(e)
        end
        from (
          select id, source, target, why,
            to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at
          from edges order by edges.created_at, id
        ) e
      ) as edges
    ) graph
  `;

export async function readGraph(db: Pick<Pool, "query">, preview = false): Promise<string> {
  const { rows } = await db.query(snapshotSql, [preview, conflictPattern]);
  return rows[0].graph;
}

// A new serialization or view needs a different validator namespace.
const generationTag = /^"g1([pf])\.([a-f0-9-]{36})\.([\w-]{43}(?:\.\d{1,10}\.\d{1,10})?)"$/;

function graphHeaders(tag: string, preview: boolean) {
  const headers = new Headers({ "Cache-Control": "private, no-store", Vary: "X-Tbrain-View, X-Tbrain-Since",
    ETag: tag, "Content-Type": "application/json" });
  if (preview) headers.set("X-Tbrain-View", "preview");
  return headers;
}

export async function readGraphResponse(db: Pick<Pool, "query">, preview: boolean, since: string | null, validator: string | null) {
  const view = preview ? "p" : "f";
  const match = validator && generationTag.exec(validator);
  const version = match && match[1] === view ? match[2] : null;
  try {
    // CASE keeps the expensive subquery out of unchanged reads. A miss reads
    // the version and both arrays from the very same PostgreSQL snapshot.
    const { rows: [row] } = await db.query(`
      select version, case when version::text = $3 then null else (${snapshotSql}) end as graph
      from graph_generation where singleton`, [preview, conflictPattern, version]);
    if (row?.graph != null) return graphSnapshot(row.graph, since, validator, preview, `g1${view}.${row.version}.`);
    if (row && validator && version === row.version) {
      return new Response(null, { status: 304, headers: graphHeaders(validator, preview) });
    }
  } catch (error) {
    // Allow older installations and read-only roles without the projection.
    if (!["42P01", "42501"].includes((error as { code: string }).code)) throw error;
  }
  return graphSnapshot(await readGraph(db, preview), since, validator, preview);
}

// The database emits two arrays of objects in a fixed order. Quotes in user
// strings are escaped, so they cannot match the unescaped field boundary.
// Verify both prefixes from the same database snapshot. No server-side history,
// tracking triggers or assumptions about transaction commit order are needed.
const start = '{"nodes":[', middle = '],"edges":[', end = ']}';
const digest = (text: string) => createHash("sha256").update(text).digest("base64url");

export function graphSnapshot(json: string, since: string | null, validator: string | null = null, preview = true, prefix = "") {
  const cut = preview && json.startsWith(start) && json.endsWith(end) ? json.indexOf(middle) : -1;
  const nodes = cut < 0 ? "" : json.slice(start.length, cut);
  const edges = cut < 0 ? "" : json.slice(cut + middle.length, -end.length);
  const tag = '"' + prefix + digest(json) + (cut < 0 ? "" : "." + nodes.length + "." + edges.length) + '"';
  const headers = graphHeaders(tag, preview);
  if (tag === validator) return new Response(null, { status: 304, headers });

  const prior = cut >= 0 && since && /^"(?:g1p\.[a-f0-9-]{36}\.)?([\w-]{43})\.(\d{1,10})\.(\d{1,10})"$/.exec(since);
  if (prior) {
    const n = Number(prior[2]), e = Number(prior[3]);
    if (n <= nodes.length && e <= edges.length &&
        digest(start + nodes.slice(0, n) + middle + edges.slice(0, e) + end) === prior[1]) {
      // A delta is not the representation identified by the full ETag.
      headers.delete("ETag");
      const base = JSON.stringify({ from: prior[0], to: tag });
      const added = start + nodes.slice(n ? n + 1 : 0) + middle + edges.slice(e ? e + 1 : 0) + end;
      return new Response(base.slice(0, -1) + "," + added.slice(1), { headers });
    }
  }
  return new Response(json, { headers });
}
