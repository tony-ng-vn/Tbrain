// Use only the ten-million-passage fixture over a local PostgreSQL socket.
import assert from "node:assert/strict";
import { Client } from "pg";
import { searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { embedQueryCached, disposeEmbeddingModel, WEIGHTS_DTYPE } from "../../scripts/lib/embeddings.mjs";

const [host,port]=process.argv.slice(2);
assert.ok(host?.startsWith("/") && Number.isInteger(+port) && +port>0 && +port<=65535);
assert.equal(WEIGHTS_DTYPE,"q8");
const db=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c work_mem=64MB -c statement_timeout=15000 -c default_transaction_read_only=on"});
await db.connect();
try {
  assert.equal((await db.query("show transaction_read_only")).rows[0].transaction_read_only,"on");
  assert.equal((await db.query("select count(*) as n from brain_dev.evidence")).rows[0].n,"10000000");
  for (let round=0;round<2;round++) for (let i=0;i<16;i++) for (const key of ["case","topic","ceramic"]) {
    const n=3+17*i;
    const query="track"+n+" "+(key==="ceramic"?key:key+n);
    const vector=await embedQueryCached(query);
    const hits=[],ms=[],ids=[];
    for (const j of (round+i)%2?[1,0]:[0,1]) {
      const start=performance.now();
      const page=await searchArchive(db,"brain_dev",{mode:"blend",contextual:!!j,query,limit:20},{embedQuery:async()=>vector});
      ms[j]=performance.now()-start;
      ids[j]=page.hits.map(h=>h.id);
      hits[j]=new Set(page.hits.map(h=>h.episode_id)).size;
    }
    assert.deepEqual(hits,[20,20]);
    assert.deepEqual(new Set(ids[0]),new Set(ids[1]));
    assert.deepEqual(ids[0].slice(10),ids[1].slice(10));
    console.log(JSON.stringify({round,i,key,ms,hits}));
  }
} finally {
  await db.end();
  await disposeEmbeddingModel();
}
