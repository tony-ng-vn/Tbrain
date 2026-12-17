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

export async function readGraph(db: Pick<Pool, "query">, preview = false): Promise<string> {
  // Small stories whose two layers are identical have no hidden text.
  // Keep their original shape and complete reasons without extra metadata.
  // Large UTF-8 values can bypass a full character count (at most four bytes per character).
  // One extra character lets a tooltip distinguish a complete body from a preview.
  const { rows } = await db.query(`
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
  `, [preview, conflictPattern]);
  return rows[0].graph;
}
