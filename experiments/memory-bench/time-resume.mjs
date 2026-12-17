// Hold one public snapshot and compare full responses from independent
// ranking and score caches. Alternate which version runs first per query.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { embedQuery, WEIGHTS_DTYPE } from "../../scripts/lib/embeddings.mjs";
import { cachedScorer, loadReranker, scoreBatches } from "../../scripts/lib/archive-rerank.mjs";
import { searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { inputs, format } from "./probe-bench.mjs";
import { seed } from "./locomo-fixture.mjs";

const [file,log,control,reverse]=process.argv.slice(2);
assert.ok(control && (!reverse || reverse==="--reverse"));
const {conversation,queries,questions}=inputs(file,log);
assert.equal(WEIGHTS_DTYPE,"q8");
const previous=await import(pathToFileURL(resolve(control,"scripts/lib/tbrain-store.mjs")));
const versions=[previous.searchArchive,searchArchive];
assert.notEqual(...versions);
const model=await loadReranker();
const {client,close}=await createTbrainTestDatabase();
try {
  await client.query("drop index brain_dev.evidence_embedding_idx");
  const known=await seed(client,0,conversation,(t,k)=>format(conversation,t,k));
  await client.query("begin isolation level repeatable read read only");
  const score=(query,texts)=>scoreBatches(model,query,texts,true);
  await score(queries[0],Array.from(known.values()).slice(0,10).map(p=>p.text));
  for (const [i,query] of queries.entries()) {
    const vector=await embedQuery(query);
    const deps=versions.map(()=>({cache:new Map(),embedQuery:async()=>vector,scorePassages:cachedScorer(score)}));
    const first=(i+Number(!!reverse))%2;
    const ms=[],reads=[],pages=[];
    for (const pass of [0,1,2]) {
      const offset=pass===2 ? pages[0].next_offset : 0;
      assert.ok(Number.isInteger(offset));
      const opts={query,mode:"passages",brief:true,wide:true,rerank:true,offset,limit:offset ? 20-offset : 10};
      ms[pass]=[];
      reads[pass]=[];
      for (const j of [first,1-first]) {
        const db={query(sql,args){
          assert.equal(reads[pass][j],undefined);
          reads[pass][j]=sql.includes("ts_rank_cd") ? "rank" : args[0].length;
          return client.query(sql,args);
        }};
        const start=performance.now();
        const result=await versions[j](db,"brain_dev",opts,deps[j]);
        ms[pass][j]=performance.now()-start;
        pages[pass]??=result;
        assert.deepEqual(result,pages[pass]);
      }
    }
    assert.deepEqual(pages[0],pages[1]);
    const ids=pages[0].hits.concat(pages[2].hits).map(hit=>{
      const p=known.get(hit.id);
      assert.equal(hit.text,p.text);
      assert.equal(hit.speaker,p.speaker);
      assert.equal(hit.episode_id,p.episode);
      return conversation["session_"+p.i][p.j].dia_id;
    });
    console.log(JSON.stringify({q:questions[i].q,first,count:pages[0].next_offset,ids,reads,ms}));
  }
  await client.query("rollback");
} finally {
  for (const worker of model.workers) worker.close();
  await model.network.dispose();
  await close();
}
