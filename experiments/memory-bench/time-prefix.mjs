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

const [file,control,option,port]=process.argv.slice(2);
const reverse=option==="--reverse-scale";
const scale=reverse || option==="--scale";
assert.ok(!option || option==="--expand" || scale);
const expand=!!option;
assert.ok(file && control,"Supply locomo10.json and a previous checkout");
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
  const begin=performance.now();
  const initial=await read(limit);
  const initialMs=performance.now()-begin;
  assert.equal(ranked,1);
  const start=performance.now();
  const page=await read(expand ? (limit===1?5:20) : Math.min(limit,5));
  const ms=performance.now()-start;
  if (expand) assert.deepEqual(page.hits.slice(0,limit),initial.hits);
  else assert.deepEqual(page.hits,initial.hits.slice(0,5));
  return {initial,page,ms,initialMs,ranked:ranked-1};
}

async function compare(client,question,vector,limit,first) {
  const pair=[];
  for (const j of [first,1-first]) pair[j]=await run(client,[previous.searchArchive,searchArchive][j],question,vector,limit);
  assert.deepEqual(pair[0].initial,pair[1].initial);
  assert.deepEqual(pair[0].page,pair[1].page);
  return pair;
}

async function largeArchive() {
  assert.ok(file.startsWith("/") && +port>0 && +port<=65535);
  const {Client}=await import("pg");
  const client=new Client({host:file,port:+port,database:"tbrain_ten_million",
    options:"-c search_path=brain_dev,public -c work_mem=64MB -c statement_timeout=15000 -c default_transaction_read_only=on"});
  await client.connect();
  try {
    await client.query("begin isolation level repeatable read read only");
    assert.equal((await client.query("select count(*) as n from brain_dev.evidence")).rows[0].n,"10000000");
    for (let round=0;round<2;round++) for (let i=0;i<16;i++) for (const key of ["case","topic","ceramic"]) {
      const n=3+17*i,first=(round+i+Number(reverse))%2;
      const query="track"+n+" "+(key==="ceramic"?key:key+n);
      const pair=await compare(client,query,await embedQuery(query),5,first);
      assert.equal(new Set(pair[0].page.hits.map(h=>h.episode_id)).size,20);
      const digest=createHash("sha256").update(JSON.stringify(pair[0].page)).digest("hex");
      console.log(JSON.stringify({round,i,key,first,digest,initialMs:pair.map(r=>r.initialMs),ms:pair.map(r=>r.ms),ranked:pair.map(r=>r.ranked)}));
    }
    await client.query("rollback");
  } finally {await client.end();}
}

async function histories() {
  const bytes=readFileSync(file);
  assert.equal(createHash("sha256").update(bytes).digest("hex"),"79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4");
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
          for (const limit of [1,expand?5:10]) {
            const first=(position/9+Number(limit===1))%2;
            const pair=await compare(client,question,vector,limit,first);
            const ids=(expand?pair[0].page:pair[0].initial).hits.map(h=>known.get(h.id).i);
            console.log(JSON.stringify({index,q,limit,first,ids,...(expand && {initialMs:pair.map(r=>r.initialMs)}),ms:pair.map(r=>r.ms),ranked:pair.map(r=>r.ranked)}));
          }
        }
      } finally {
        await client.query("rollback");
      }
    } finally {await close();}
  }
  assert.equal(n,1978);
}

if (scale) await largeArchive();
else await histories();
