// Measure a follow-up on the same snapshot with resident model scores.
// Both versions must return the same response, including continuation offsets.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { embedQuery, WEIGHTS_DTYPE } from "../../scripts/lib/embeddings.mjs";
import { seed } from "./locomo-fixture.mjs";

const [file,control]=process.argv.slice(2);
assert.ok(file && control,"Supply locomo10.json and a previous checkout");
const bytes=readFileSync(file);
assert.equal(createHash("sha256").update(bytes).digest("hex"),"79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4");
assert.equal(WEIGHTS_DTYPE,"q8");
const previous=await import(pathToFileURL(resolve(control,"scripts/lib/tbrain-store.mjs")));
assert.notEqual(searchArchive,previous.searchArchive);

async function run(client,search,query,vector,limit) {
  const cache=new Map();
  let ranked=0;
  const db={query:async(...args)=>{
    const result=await client.query(...args);
    if (result.rows[0]?.blend_score!=null) ranked++;
    return result;
  }};
  const read=limit=>search(db,"brain_dev",{query,mode:"blend",deep:true,limit},{cache,embedQuery:async()=>vector});
  const initial=await read(limit);
  assert.equal(ranked,1);
  const start=performance.now();
  const page=await read(Math.min(limit,5));
  const ms=performance.now()-start;
  assert.deepEqual(page.hits,initial.hits.slice(0,5));
  return {initial,page,ms,ranked:ranked-1};
}

let n=0;
for (const [index,{conversation,qa}] of JSON.parse(bytes).entries()) {
  const {client,close}=await createTbrainTestDatabase();
  try {
    await client.query("set search_path=brain_dev,public");
    await client.query("drop index brain_dev.evidence_embedding_idx");
    const known=await seed(client,index,conversation);
    await client.query("begin isolation level repeatable read read only");
    try {
      for (const [q,{question,evidence}] of qa.entries()) {
        if (!evidence.some(e=>/^D\d+:\d+$/.test(e.trim()))) continue;
        const position=n++;
        if (position%9) continue;
        const vector=await embedQuery(question.trim());
        for (const limit of [1,10]) {
          const first=(position/9+Number(limit===1))%2;
          const pair=[];
          for (const j of [first,1-first]) pair[j]=await run(client,[previous.searchArchive,searchArchive][j],question,vector,limit);
          assert.deepEqual(pair[0].initial,pair[1].initial);
          assert.deepEqual(pair[0].page,pair[1].page);
          const ids=pair[0].initial.hits.map(h=>known.get(h.id).i);
          console.log(JSON.stringify({index,q,limit,first,ids,ms:pair.map(r=>r.ms),ranked:pair.map(r=>r.ranked)}));
        }
      }
    } finally {
      await client.query("rollback");
    }
  } finally {await close();}
}
assert.equal(n,1978);
