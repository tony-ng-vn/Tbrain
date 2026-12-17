// Fill missing evidence vectors and repair missing or incompatible node vectors.
// A node may change during inference. Only commit against the revision and
// embedding profile we read, leaving any lost race for a later sweep.
// Writes stay OUT of brain.mjs's verbs and the ingest pipeline on purpose:
// the capture path stays lean and model-free, and this catches up after.
// BRAIN_SCHEMA=brain_dev targets the sandbox. --limit N caps the combined rows.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import os, { tmpdir } from "node:os";
import { schemaTables, makeClient } from "./brain.mjs";
import { disposeEmbeddingModel, embedDocuments, NODE_EMBEDDING_CONFIG, WEIGHTS_DTYPE } from "./lib/embeddings.mjs";
import { STORY_PROFILE, embedStory, pendingStory, storyPassagesEnabled } from "./lib/story-passages.mjs";
import { acquireProcessLock } from "./lib/process-lock.mjs";
import { parseIndexScope, resolveIndexScope } from "./lib/index-status.mjs";
import { runTracedCli, recordTraceInput } from "./lib/operation-cli.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// Bound padding and native memory. Only short fp32 passages from one episode
// share inference. Nodes and quantized inference stay single-row.
export const EMBED_BATCH_SIZE = WEIGHTS_DTYPE === "fp32" ? 4 : 1;
export const EMBED_PAGE_SIZE = 64;
const DEFAULT_SWEEP_LOCK_PATH = join(tmpdir(), "fuzzy-brain-embed-sweep.lock");

export function acquireSweepLock(lockPath = process.env.FUZZY_BRAIN_EMBED_LOCK || DEFAULT_SWEEP_LOCK_PATH) {
  return acquireProcessLock(lockPath, "an embedding sweep");
}

function vectorLiteral(vec) {
  return `[${vec.join(",")}]`;
}

// A node embeds as its whole meaning: title plus both layers. body falls
// back to raw at write time, so skip it when identical to avoid embedding
// the same words twice.
function nodeText(row) {
  const body = row.body !== row.raw ? row.body : "";
  return [row.title, row.raw, body].filter(Boolean).join("\n");
}

export function remainingLimit(limit, filled) {
  return limit === null ? null : Math.max(0, limit - filled);
}

function validLimit(limit) {
  if (limit !== null && (!Number.isSafeInteger(limit) || limit <= 0)) {
    throw Object.assign(new Error("--limit needs a positive integer"), { code: "invalid" });
  }
  return limit;
}

function validDuration(duration) {
  if (duration !== null && (!Number.isSafeInteger(duration) || duration <= 0)) {
    throw Object.assign(new Error("The indexing time allowance must be a positive whole number."), { code: "invalid" });
  }
  return duration;
}

export function parseSweepArgs(args) {
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i], value = args[i + 1];
    if (!["--limit", "--source-id", "--receipt-id", "--max-seconds"].includes(key) || key in values || !value || value.startsWith("--")) {
      throw Object.assign(new Error("Invalid index repair arguments."), { code: "invalid" });
    }
    values[key] = value;
  }
  const scope = parseIndexScope({
    ...(values["--source-id"] ? { source_id: values["--source-id"] } : {}),
    ...(values["--receipt-id"] ? { receipt_id: values["--receipt-id"] } : {}),
  });
  const seconds = values["--max-seconds"] === undefined ? null : validDuration(Number(values["--max-seconds"]));
  return { scope, limit: validLimit(values["--limit"] === undefined ? null : Number(values["--limit"])),
    ...(seconds === null ? {} : { maxDurationMs: validDuration(seconds * 1000) }),
  };
}

export async function runEmbeddingSweep(client, { schema = "public", scope = {}, limit = null, maxDurationMs = null, now = () => performance.now(), embed = embedDocuments } = {}) {
  validLimit(limit);
  validDuration(maxDurationMs);
  const started = now();
  let timeLimitReached = false;
  const shouldStop = () => {
    if (maxDurationMs !== null && now() - started >= maxDurationMs) timeLimitReached = true;
    return timeLimitReached;
  };
  const resolved = await resolveIndexScope(client, schema, scope);
  const tables = schemaTables(schema);
  const selected = Boolean(resolved.scope.source_id || resolved.scope.receipt_id);
  const filter = resolved.episodeId ? " and v.episode_id=$2" : resolved.scope.source_id ? " and e.source_id=$2" : "";
  const nodeOptions = {
    label: "nodes",
    selectSql: `select id, title, raw, body, reading_revision, embedding_config from ${tables.nodes}
      where embedding is null or embedding_config is distinct from $2 order by created_at desc,id limit $1`,
    selectValues: [NODE_EMBEDDING_CONFIG],
    updateSql: `update ${tables.nodes} t set embedding = v.vec::vector, embedding_config = $5
      from unnest($1::uuid[], $2::text[], $3::bigint[], $4::text[]) v(id, vec, revision, config)
      where t.id = v.id and t.reading_revision = v.revision
        and t.embedding_config is not distinct from v.config
        and (t.embedding is null or t.embedding_config is distinct from $5)`,
    writeGuard: rows => [rows.map(r => r.reading_revision), rows.map(r => r.embedding_config), NODE_EMBEDDING_CONFIG],
    toText: nodeText, embed, shouldStop,
  };
  // A large archive must not consume every slot before saved thoughts get a turn.
  const nodeShare = limit === null ? null : Math.ceil(limit / 2);
  let nodes = selected ? 0 : await sweepTable(client, { ...nodeOptions, limit: nodeShare });
  const evidence = await sweepTable(client, {
    label: "evidence",
    selectSql: `select v.id, v.quote, v.episode_id, v.xmin::text as version from ${tables.evidence} v join ${tables.episodes} e on e.id=v.episode_id
      where v.embedding is null${filter} order by v.ingested_at desc,v.id limit $1`,
    updateSql: `update ${tables.evidence} t set embedding = v.vec::vector
      from unnest($1::uuid[], $2::text[], $3::text[]) v(id, vec, version)
      where t.id = v.id and t.embedding is null and t.xmin::text = v.version`,
    writeGuard: rows => [rows.map(r => r.version)],
    batchEnd: (rows, start, seen) => {
      // Keep single-row deadline checks in the last 100 ms.
      if (EMBED_BATCH_SIZE === 1 || (maxDurationMs !== null && maxDurationMs - (now() - started) <= 100)) return start + 1;
      const first = rows[start];
      const maxChars = Math.min(128, Math.max(16, first.quote.length * 2));
      // Only distinct, uncached texts occupy model inputs. Repeated
      // rows still count against the same page, row and write guards.
      // Start every page with the same small checkpoint batch so the
      // first write is quick and identical pages use identical padding.
      const inputs = new Set();
      let end = start;
      do {
        const text = rows[end++].quote;
        if (!seen.has(text)) inputs.add(text);
      } while ((start === 0 ? end : inputs.size) < EMBED_BATCH_SIZE && end < rows.length &&
          rows[end].episode_id === first.episode_id && rows[end].quote.length <= maxChars);
      return end;
    },
    selectValues: selected ? [resolved.episodeId ?? resolved.scope.source_id] : [],
    toText: row => row.quote, limit: remainingLimit(limit, nodes), embed, shouldStop,
  });
  const unused = remainingLimit(limit, evidence + nodes);
  if (!selected && limit !== null && nodes === nodeShare && unused > 0) {
    nodes += await sweepTable(client, { ...nodeOptions, limit: unused });
  }
  // Base vectors keep priority. A story consumes one remaining row slot
  // and commits all its offsets and vectors together under the same guard.
  const extra = {};
  if (!selected && storyPassagesEnabled()) {
    extra.passages = await sweepTable(client, {
      label: "story passages", limit: remainingLimit(limit, nodes + evidence), shouldStop,
      selectSql: `select id, body, reading_revision, story_profile from ${tables.nodes}
        where embedding is not null and embedding_config=$2 and ${pendingStory("$3")}
        order by created_at desc,id limit $1`,
      selectValues: [NODE_EMBEDDING_CONFIG, STORY_PROFILE],
      updateSql: `update ${tables.nodes} t set story_embeddings = v.vec::vector(768)[],
        story_offsets = v.offsets::int4range[], story_revision = v.revision, story_profile = $6
        from unnest($1::uuid[], $2::text[], $3::bigint[], $4::text[], $5::text[]) v(id, vec, revision, profile, offsets)
        where t.id = v.id and t.reading_revision = v.revision and t.story_profile is not distinct from v.profile
          and t.embedding is not null and t.embedding_config = $7 and ${pendingStory("$6")}`,
      writeGuard: (rows, sets) => [rows.map(r => r.reading_revision), rows.map(r => r.story_profile),
        sets.map(set => `{${set.map(w => `"[${w.start},${w.end})"`)}}`), STORY_PROFILE, NODE_EMBEDDING_CONFIG],
      toText: row => row.body, embed: async ([body]) => [await embedStory(body, embed)],
      serialize: set => `{${set.map(w => `"${vectorLiteral(w.vector)}"`)}}`,
    });
  }
  return { evidence, nodes, ...extra, ...(maxDurationMs === null ? {} : { time_limit_reached: timeLimitReached }) };
}

export async function sweepTable(client, { label, selectSql, selectValues = [], updateSql, writeGuard, serialize = vectorLiteral, toText, limit, batchEnd = (_, start) => start + 1, embed = embedDocuments, shouldStop = () => false }) {
  let filled = 0;
  let stalledPages = 0;
  for (;;) {
    const remaining = limit === null ? EMBED_PAGE_SIZE : Math.min(EMBED_PAGE_SIZE, limit - filled);
    if (remaining <= 0 || shouldStop()) break;
    const { rows } = await client.query(selectSql, [remaining, ...selectValues]);
    if (rows.length === 0) break;
    const pageStart = filled;

    // Shorter passages go first so a time-limited page can finish more work.
    rows.sort((a, b) => toText(a).length - toText(b).length);
    // A page belongs to one invocation, with a fixed model, weight profile
    // and text cap. Never reuse a previous page's vectors or mix episodes.
    const byEpisode = new Map();
    const pageVectors = [];
    let committed = 0;
    const flush = async () => {
      const completed = rows.slice(committed, pageVectors.length);
      if (!completed.length) return true;
      const sets = pageVectors.slice(committed);
      const res = await client.query(updateSql, [
        completed.map(r => r.id), sets.map(serialize),
        ...(writeGuard ? writeGuard(completed, sets) : []),
      ]);
      filled += res.rowCount;
      committed = pageVectors.length;
      // Do not retry a changed revision or fight another profile.
      return !writeGuard || res.rowCount === completed.length;
    };
    for (let i = 0; i < rows.length;) {
      if (shouldStop()) break;
      // Publish the first guarded batch immediately. Keep its vectors for
      // same-episode reuse and pay at most one extra write per table sweep.
      if (i > 0 && writeGuard && filled === 0) {
        if (!await flush()) return filled;
        if (shouldStop()) break;
      }
      const episode = rows[i].episode_id;
      const seen = byEpisode.get(episode) ?? new Map();
      const next = batchEnd(rows, i, seen);
      const batch = rows.slice(i, next);
      const texts = batch.map(toText);
      if (episode && !batch.every(row => row.episode_id === episode)) throw new Error("Mixed embedding episodes");
      if (episode) byEpisode.set(episode, seen);
      const missing = [...new Set(texts)].filter(text => !seen.has(text));
      const vectors = missing.length ? await embed(missing) : [];
      if (vectors.length !== missing.length) throw new Error("Embedding count does not match batch size");
      missing.forEach((text, index) => seen.set(text, vectors[index]));
      pageVectors.push(...texts.map(text => seen.get(text)));
      i = next;
    }
    // Save a partial page even if the time allowance expired.
    if (!pageVectors.length || !await flush()) break;
    // A page that selects rows but fills none means the null guard is
    // no-oping every update -- e.g. a concurrent sweep owns these rows.
    // Selecting the same page forever would spin without progress, so two
    // strikes and this sweep bows out; whoever is filling keeps going.
    if (filled === pageStart) {
      stalledPages++;
      if (stalledPages >= 2) {
        console.log(`  ${label}: two pages with no progress -- another sweep is filling these rows, stopping`);
        break;
      }
    } else {
      stalledPages = 0;
    }
    console.log(`  ${label}: ${filled} filled so far`);
  }
  return filled;
}

async function main() {
  loadEnvLocal();
  const { scope, limit, maxDurationMs = null } = parseSweepArgs(process.argv.slice(2));
  await recordTraceInput({ ...scope, limit, max_duration_ms: maxDurationMs });

  // Lowest CPU priority, set before the model loads so the inference
  // threads inherit it: the fp32 backfill once saturated every core for
  // days and starved the whole machine. The sweep takes as long as it
  // takes either way; the machine stays usable meanwhile.
  try {
    os.setPriority(19);
  } catch {
    // not permitted on some platforms; the sweep still runs
  }

  const schema = process.env.BRAIN_SCHEMA || "public";
  const releaseSweepLock = acquireSweepLock();
  const client = makeClient();
  const started = Date.now();
  try {
    await client.connect();
    const filled = await runEmbeddingSweep(client, { schema, scope, limit, maxDurationMs });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    console.log(
      [
        `embed-sweep summary (${schema})`,
        `  evidence filled ${filled.evidence}`,
        `  nodes    filled ${filled.nodes}`,
        ...(filled.passages === undefined ? [] : [`  stories  filled ${filled.passages}`]),
        `  wall     ${seconds}s`,
        ...(filled.time_limit_reached ? ["  Time allowance reached; completed vectors are saved."] : []),
      ].join("\n"),
    );
    return { indexed_evidence: filled.evidence, indexed_nodes: filled.nodes,
      ...(maxDurationMs === null ? {} : { time_limit_reached: filled.time_limit_reached }),
    };
  } finally {
    try {
      await client.end();
    } finally {
      try {
        await disposeEmbeddingModel();
      } finally {
        releaseSweepLock();
      }
    }
  }
}

function loadEnvLocal() {
  try {
    const text = readFileSync(join(here, "..", ".env.local"), "utf8");
    for (const line of text.split("\n")) {
      const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (match && !(match[1] in process.env)) process.env[match[1]] = match[2];
    }
  } catch {
    // no .env.local; rely on the environment
  }
}

// Only sweep when run directly; importing for tests must not.
if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnvLocal();
  runTracedCli("index_cli", "index_repair", process.argv.slice(2), main).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
