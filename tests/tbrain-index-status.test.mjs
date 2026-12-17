import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
import { importTransfer, readReceipt } from "../scripts/lib/tbrain-store.mjs";
import { indexStatus } from "../scripts/lib/index-status.mjs";

test("index status separates committed sources from pending semantic search", async t => {
  const database = await isolatedDatabase(t);
  const client = database.client;
  const source = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'index_test','Index test')", [source]);
  const empty = await indexStatus(client, "brain_dev", { source_id: source });
  assert.equal(empty.semantic_index.state, "empty");
  const receipt = await importTransfer(client, "brain_dev", fixture({ source_id: source }), { authorized: true, allowedSourceIds: [source] });
  const before = await readReceipt(client, "brain_dev", receipt.id);
  await client.query("insert into brain_dev.nodes(type,title,raw,body) values('note','Pending node','Same raw','Same raw')");
  const pending = await indexStatus(client, "brain_dev", { receipt_id: receipt.id });
  assert.deepEqual(pending.evidence, { total: 2, indexed: 0, pending: 2 });
  assert.equal(pending.nodes, null);
  assert.equal(pending.semantic_index.state, "pending");
  assert.equal(pending.text_search_available, true);
  assert.equal(pending.scope.receipt_id, receipt.id);
  assert.doesNotMatch(JSON.stringify(pending), /Maybe I could|Same raw/);
  const vector = `[${[1, ...Array(767).fill(0)].join(",")}]`;
  await client.query("update brain_dev.evidence set embedding=$1::vector where id=$2", [vector, receipt.evidence_ids[0]]);
  const partial = await indexStatus(client, "brain_dev", { source_id: source });
  assert.deepEqual(partial.evidence, { total: 2, indexed: 1, pending: 1 });
  assert.equal(partial.nodes, null);
  await client.query("update brain_dev.evidence set embedding=$1::vector where id=$2", [vector, receipt.evidence_ids[1]]);
  const complete = await indexStatus(client, "brain_dev", { receipt_id: receipt.id });
  assert.equal(complete.semantic_index.state, "complete");
  const all = await indexStatus(client, "brain_dev");
  assert.deepEqual(all.nodes, { total: 1, indexed: 0, pending: 1 });
  assert.equal(all.semantic_index.state, "pending");
  assert.deepEqual(await readReceipt(client, "brain_dev", receipt.id), before);
  await assert.rejects(indexStatus(client, "brain_dev", { receipt_id: randomUUID() }), { code: "not_found" });
  await assert.rejects(indexStatus(client, "brain_dev", { source_id: randomUUID() }), { code: "not_found" });
});

test("index filters reject ambiguity and invalid identifiers before database work", async () => {
  const client = { query() { throw new Error("database must not run"); } };
  for (const input of [{ source_id: "bad" }, { receipt_id: "bad" }, { source_id: randomUUID(), receipt_id: randomUUID() }, { typo: true }]) {
    await assert.rejects(indexStatus(client, "brain_dev", input), { code: "invalid" });
  }
});

test("global projections survive profile changes, rollbacks, rebuilds and truncation", async t => {
  const { client } = await isolatedDatabase(t);
  const { NODE_EMBEDDING_CONFIG } = await import("../scripts/lib/embeddings.mjs");
  const { readFile } = await import("node:fs/promises");
  const status = async () => (await indexStatus(client, "brain_dev")).nodes;
  const vector = JSON.stringify(Array(768).fill(1));
  await client.query(`insert into brain_dev.nodes(type,title,raw,body,embedding,embedding_config)
    select 'note','test','test','test',$1::vector,$2 from generate_series(1,3)`, [vector, NODE_EMBEDDING_CONFIG]);
  assert.deepEqual(await status(), { total: 3, indexed: 3, pending: 0 });
  await client.query("begin");
  await client.query("update brain_dev.nodes set embedding_config='old'");
  assert.equal((await status()).pending, 3);
  await client.query("delete from brain_dev.nodes");
  assert.equal((await status()).total, 0);
  await client.query("rollback");
  assert.equal((await status()).indexed, 3);
  await client.query("begin; set local search_path=brain_dev,public");
  await client.query("delete from read_counts where layer='nodes'");
  assert.equal((await status()).indexed, 3);
  await client.query(await readFile(new URL("../scripts/scale-schema.sql", import.meta.url), "utf8"));
  assert.equal((await client.query("select sum(total)::int n from read_counts")).rows[0].n, 3);
  await client.query("truncate nodes cascade");
  assert.equal((await status()).total, 0);
  await client.query("commit");
});
