import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readGraph } from "../lib/read-graph.ts";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";

test("graph order, raw text, directed links and reasons survive a database read", async t => {
  const { client } = await isolatedDatabase(t);
  await client.query("set search_path to brain_dev, public");
  await client.query("set time zone 'America/Los_Angeles'");
  const graph = JSON.parse(await readFile(new URL("fixtures/graph.json", import.meta.url)));
  assert.deepEqual(JSON.parse(await readGraph(client)), { nodes: [], edges: [] });
  // Insert ties backwards so accidental heap ordering cannot pass.
  for (const row of [...graph.nodes].reverse()) {
    await client.query("insert into nodes(id,type,title,body,raw,created_at) values($1,$2,$3,$4,$5,$6)",
      [row.id, row.type, row.title, row.body, row.raw, row.created_at]);
  }
  for (const row of [...graph.edges].reverse()) {
    await client.query("insert into edges(id,source,target,why,created_at) values($1,$2,$3,$4,$5)",
      [row.id, row.source, row.target, row.why, row.created_at]);
  }
  await assert.rejects(client.query("insert into edges(source,target,why) values($1,gen_random_uuid(),'Missing target')",
    [graph.nodes[0].id]), { code: "23503" });
  assert.deepEqual(JSON.parse(await readGraph(client)), graph);
});
