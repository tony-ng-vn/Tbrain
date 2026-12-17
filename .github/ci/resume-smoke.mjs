// CI only, after smoke-vectors.mjs restore. Run the same frozen loader functions,
// overlapping the fresh query sweep with the independent database work.
import { resolveTier } from "../../experiments/recall-bench/config.mjs";
import { benchClient } from "../../experiments/recall-bench/lib/safety.mjs";
import { readJsonl } from "../../experiments/recall-bench/lib/jsonl.mjs";
import { buildTermStats } from "../../experiments/recall-bench/lib/term-stats.mjs";
import { embedMemories, buildIndexes, cacheQueryVectors } from "../../experiments/recall-bench/load.mjs";

const tier = resolveTier("smoke1k");
const dir = "experiments/recall-bench/.out/smoke1k";

async function loadQueries() {
  const queries = [];
  for (const split of ["dev", "test"]) {
    const rows = await Array.fromAsync(readJsonl(dir + "/queries-" + split + ".jsonl"));
    if (rows.length !== tier.queriesPerSplit) throw new Error("Incomplete " + split + " questions");
    queries.push(...rows);
  }
  const { cached, ms } = await cacheQueryVectors(queries, dir + "/query-vectors.f32");
  console.log("Embedded %d queries in %d ms", cached, ms);
}

async function loadDocuments() {
  const client = benchClient();
  await client.connect();
  try {
    // smoke-vectors restored only rows with a matching id and body hash.
    // Recompute any missing document embeddings before building indexes.
    const { embedded, ms } = await embedMemories(client, tier);
    console.log("Embedded %d documents in %d ms", embedded, ms);
    const report = await buildIndexes(client, tier);
    const stats = await buildTermStats(client, tier);
    if (stats.totalDocs !== tier.memories) throw new Error("Incomplete smoke corpus");
    console.log("Indexes", report.timings, report.notices, "term stats", stats);
  } finally {
    await client.end();
  }
}

await Promise.all([loadQueries(), loadDocuments()]);
