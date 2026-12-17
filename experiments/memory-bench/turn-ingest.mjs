// Agent Memory Bench conv-26. Time an acknowledged write and semantic
// indexing for each turn. Never run this against a configured archive.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { runEmbeddingSweep } from "../../scripts/embed-sweep.mjs";
import { indexStatus } from "../../scripts/lib/index-status.mjs";
import { disposeEmbeddingModel, WEIGHTS_DTYPE } from "../../scripts/lib/embeddings.mjs";
import { importTransfer, readEvidence, searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { inputs, format } from "./probe-bench.mjs";
import { load } from "./score.mjs";

const [corpus,log,output]=process.argv.slice(2);
assert.ok(corpus && log && output,"Supply locomo10.json, probes.jsonl and a new output file");
const threads=Number(process.env.EMBEDDING_THREADS);
assert.ok([2,6].includes(threads));
assert.equal(WEIGHTS_DTYPE,"q8");
const {conversation,queries,questions,records,lengths}=inputs(corpus,log);
assert.deepEqual(records,load("agent-probes"));
assert.deepEqual(questions,load("probe-questions"));
assert.deepEqual([lengths],load("probe-lengths"));
const turns=Object.keys(conversation).filter(k=>/^session_\d+$/.test(k))
  .sort((a,b)=>Number(a.slice(8))-Number(b.slice(8)))
  .flatMap(k=>conversation[k].map(t=>({id:t.dia_id,speaker:t.speaker,text:format(conversation,t,k)})));
assert.equal(turns.length,419);

const {client,close}=await createTbrainTestDatabase();
try {
  const schema="brain_dev";
  const setting=async name=>(await client.query("show "+name)).rows[0][name];
  assert.equal(await setting("fsync"),"on");
  assert.equal(await setting("synchronous_commit"),"on");
  const {id:source_id}=(await client.query("insert into brain_dev.sources(kind,label) values('archive_test','conv-26') returning id")).rows[0];
  const auth={authorized:true,allowedSourceIds:[source_id]};
  const saved=new Map();
  let archiveMs=0;
  const start=performance.now();
  for (const {id,speaker,text} of turns) {
    const begin=performance.now();
    const receipt=await importTransfer(client,schema,{
      format:"tbrain.transfer.v1",source_id,source_key:id,revision:"1",
      source:{platform:"LoCoMo",conversation_id:"conv-26",title:null,project:null},
      coverage:{kind:"model_assembled",completeness:"partial",from:null,until:null,
        limitations:["One formatted benchmark turn."],omissions:[]},
      messages:[{id,speaker,text,role:"other",at:null,fidelity:"verbatim"}],reflection:null,relation:null,
    },auth);
    archiveMs+=performance.now()-begin;
    assert.equal(receipt.state,"committed");
    assert.equal(receipt.replayed,false);
    assert.equal(receipt.evidence_ids.length,1);
    const result=await runEmbeddingSweep(client,{schema,scope:{receipt_id:receipt.id},limit:1});
    assert.deepEqual(result,{evidence:1,nodes:0});
    saved.set(receipt.evidence_ids[0],{id,speaker,text,archive:receipt.id});
  }
  const ms=performance.now()-start;
  const {evidence}=await indexStatus(client,schema,{source_id});
  assert.deepEqual(evidence,{total:419,indexed:419,pending:0});
  assert.equal(saved.size,419);
  assert.equal(new Set([...saved.values()].map(v=>v.archive)).size,419);
  let verified=0;
  for (const [id,row] of saved) {
    const {evidence:v}=await readEvidence(client,schema,{id,context:0});
    assert.deepEqual([v.id,v.archive_id,v.speaker,v.text],[id,row.archive,row.speaker,row.text]);
    verified++;
  }
  // Exercise the indexed archive as written, including the HNSW index.
  const orders=[];
  for (const query of queries) {
    const {hits}=await searchArchive(client,schema,{query,mode:"passages",limit:10});
    orders.push(hits.map(h=>{
      const row=saved.get(h.id);
      assert.deepEqual([h.archive_id,h.speaker,h.text],[row.archive,row.speaker,row.text]);
      return row.id;
    }));
  }
  writeFileSync(output,JSON.stringify({threads,ms,archiveMs,verified,indexed:evidence.indexed,orders})+"\n",{flag:"wx"});
} finally {
  await close();
  await disposeEmbeddingModel();
}
