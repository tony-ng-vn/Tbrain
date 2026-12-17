import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";
import { searchArchive } from "../scripts/lib/tbrain-store.mjs";

test("fresh installs support text retrieval without model packages or a vector extension",async t=>{
  const {client}=await isolatedDatabase(t);
  const {rows}=await client.query("select extname from pg_extension where extname='vector'");
  assert.deepEqual(rows,[]);
  const manifest=JSON.parse(readFileSync("package-lock.json"));
  assert.ok(!Object.keys(manifest.packages).some(name=>/onnxruntime|@huggingface/.test(name)));
  for (const mode of ["literal","exact","episodes","messages"]) {
    const page=await searchArchive(client,"brain_dev",{query:"unknown",mode});
    assert.equal(page.state,"no_matches");
  }
});

test("upgrades preserve old data, count each node once and advance the reading revision once",async t=>{
  const {client}=await isolatedDatabase(t);
  const {indexStatus}=await import("../scripts/lib/index-status.mjs");
  await client.query(`
    begin;
    set local search_path=brain_dev,public;
    alter trigger bump_reading_revision on brain_dev.nodes rename to invalidate_node_embedding;
    alter table brain_dev.nodes add column embedding text;
    insert into brain_dev.nodes(type,title,raw,body,embedding,reading_revision)
      values ('note','test','original','first','legacy',7);
    update brain_dev.read_counts set total=0 where layer='nodes';
    insert into brain_dev.read_counts(layer,profile,total,indexed) values ('nodes',':old',1,1);
  `);
  assert.equal((await indexStatus(client,"brain_dev")).nodes.total,1);
  for (let i=0;i<2;i++) {
    for (const script of ["recall-schema","scale-schema"]) {
      await client.query(readFileSync("scripts/"+script+".sql","utf8"));
    }
    assert.equal((await indexStatus(client,"brain_dev")).nodes.total,1);
  }
  const {rows}=await client.query(`update brain_dev.nodes set body='second'
    returning reading_revision::int as revision,raw,embedding`);
  assert.deepEqual(rows,[{revision:8,raw:"original",embedding:"legacy"}]);
  assert.equal((await client.query("select count(*)::int n from pg_trigger where tgrelid='brain_dev.nodes'::regclass and tgname in ('invalidate_node_embedding','bump_reading_revision')")).rows[0].n,1);
  await client.query("rollback");
});
