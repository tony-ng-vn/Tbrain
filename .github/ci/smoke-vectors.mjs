// The frozen loader always regenerates query vectors, indexes and term stats.
// Only reuse document inference, and only against freshly generated input.
import { readFile, writeFile } from "node:fs/promises";
import { resolveTier } from "../../experiments/recall-bench/config.mjs";
import { benchClient } from "../../experiments/recall-bench/lib/safety.mjs";
import { readJsonl } from "../../experiments/recall-bench/lib/jsonl.mjs";
import { copyMemories, createSchema } from "../../experiments/recall-bench/load.mjs";

const tier = resolveTier("smoke1k");
const dir = "experiments/recall-bench/.out/smoke1k";
const file = dir + "/document-vectors.json";
const client = benchClient();
await client.connect();
try {
  if (process.argv[2] === "save") {
    const { rows } = await client.query(`
      select id, sha256(convert_to(body, 'UTF8'))::text as digest, embedding::text as vector
      from bench_smoke.memories where embedding is not null order by id`);
    if (rows.length !== tier.memories) throw new Error("Incomplete smoke embeddings");
    await writeFile(file, JSON.stringify(rows));
  } else if (process.argv[2] === "restore") {
    await createSchema(client, tier);
    await copyMemories(client, tier, readJsonl(dir + "/memories.jsonl"));
    // Treat the cache as data. The loader embeds any missing or changed rows.
    const { rowCount } = await client.query(`
      update bench_smoke.memories m set embedding = v.vector::vector
      from jsonb_to_recordset($1::jsonb) as v(id bigint, digest text, vector text)
      where m.id = v.id and sha256(convert_to(m.body, 'UTF8'))::text = v.digest`,
    [await readFile(file, "utf8")]);
    console.log("Restored %d document vectors", rowCount);
  } else throw new Error("Expected save or restore");
} finally {
  await client.end();
}
