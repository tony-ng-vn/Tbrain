// Compare simultaneous, disjoint pages with a single request for the same
// twenty hits. Fresh caches per arm. Share only the underlying model weights.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { makeClient } from "../../scripts/brain.mjs";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { loadReranker, scoreBatches } from "../../scripts/lib/archive-rerank.mjs";
import { embedQuery, WEIGHTS_DTYPE } from "../../scripts/lib/embeddings.mjs";
import { seed } from "./locomo-fixture.mjs";

const [file,control]=process.argv.slice(2);
assert.ok(file && control,"Supply locomo10.json and a previous checkout");
const bytes=readFileSync(file);
assert.equal(createHash("sha256").update(bytes).digest("hex"),"79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4");
assert.equal(WEIGHTS_DTYPE,"q8");
async function reader(root) {
  const lib=file=>import(pathToFileURL(resolve(root,"scripts/lib",file+".mjs")));
  const {embedQueryCached,LruCache}=await lib("embeddings");
  const {cachedScorer}=await lib("archive-rerank");
  const {searchArchive}=await lib("tbrain-store");
  return {embedQueryCached,LruCache,cachedScorer,searchArchive};
}
const versions=[await reader(control),await reader(".")];
assert.notEqual(versions[0].searchArchive,versions[1].searchArchive);
const model=await loadReranker();
async function run(clients,query,pages,j) {
  const version=versions[j];
  const cache=new version.LruCache(500);
  let embeddings=0,passes=0;
  const embedFn=text=>{embeddings++;return embedQuery(text);};
  const deps={
    embedQuery:text=>version.embedQueryCached(text,{cache,embedFn}),
    scorePassages:version.cachedScorer((text,excerpts)=>{
      passes++;
      return scoreBatches(model,text,excerpts,true);
    }),
  };
  const limit=20/pages;
  const start=performance.now();
  const tasks=clients.slice(0,pages).map((client,i)=>version.searchArchive(client,"brain_dev",
    {query,mode:"blend",deep:true,limit,offset:i*limit},deps));
  const results=await Promise.allSettled(tasks);
  const ms=performance.now()-start;
  const responses=results.map(result=>{
    if (result.status==="rejected") throw result.reason;
    return result.value;
  });
  return {responses,ms,embeddings,passes};
}

let n=0;
try {
  for (const [index,{conversation,qa}] of JSON.parse(bytes).entries()) {
    const {url,client,close}=await createTbrainTestDatabase();
    const clients=[client];
    try {
      await client.query("drop index brain_dev.evidence_embedding_idx");
      const known=await seed(client,index,conversation);
      for (let i=1;i<4;i++) {
        const other=makeClient({connectionString:url});
        clients.push(other);
        await other.connect();
      }
      for (const db of clients) await db.query("set search_path=brain_dev,public");
      for (const [q,{question,evidence}] of qa.entries()) {
        if (!evidence.some(e=>/^D\d+:\d+$/.test(e.trim()))) continue;
        const position=n++;
        if (position%23) continue;
        const sample=position/23;
        let hits;
        for (let step=0;step<3;step++) {
          const pages=[1,2,4][(sample+step)%3];
          const first=(sample+step)%2;
          const pair=[];
          for (const j of [first,1-first]) pair[j]=await run(clients,question,pages,j);
          assert.deepEqual(pair[0].responses,pair[1].responses);
          const joined=pair[1].responses.flatMap(r=>r.hits);
          hits??=joined;
          assert.deepEqual(joined,hits);
          console.log(JSON.stringify({index,q,pages,first,ids:hits.map(h=>known.get(h.id).i),
            ms:pair.map(r=>r.ms),embeddings:pair.map(r=>r.embeddings),passes:pair.map(r=>r.passes)}));
        }
      }
    } finally {
      await Promise.allSettled(clients.slice(1).map(db=>db.end()));
      await close();
    }
  }
  assert.equal(n,1978);
} finally {
  for (const worker of model.workers) worker.close();
  await model.network.dispose();
}
