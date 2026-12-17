// Compare the same searches on an isolated ten-million-row synthetic archive.
// Persist only timings and a digest of each pair of identical full responses.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { load } from "./score.mjs";

const families=["case","topic","ceramic","episodes","wide","role"];
function request(key,i) {
  const n=3+17*i;
  const query="track"+n+" "+(key==="ceramic"?"ceramic":(key==="topic"?"topic":"case")+n);
  return {query,limit:20,mode:key==="episodes"?"episodes":key==="wide"?"hybrid":"blend",
    ...(key==="wide"?{wide:true}:{}),...(key==="role"?{role:"user"}:{})};
}

export function timingSummary(sample) {
  const percentile=(column,q)=>{
    const values=sample.map(r=>r.ms[column]).sort((a,b)=>a-b);
    return +values[Math.ceil(values.length*q)-1].toFixed(2);
  };
  return {n:sample.length,before:percentile(0,.5),after:percentile(1,.5),
    p95Before:percentile(0,.95),p95After:percentile(1,.95),
    faster:sample.filter(r=>r.ms[1]<r.ms[0]).length};
}

function checkPair(ms) {
  assert.ok(Array.isArray(ms) && ms.length===2 && ms.every(x=>Number.isFinite(x) && x>0));
}

export function conversationTimes(rows) {
  const original=load("locomo");
  assert.equal(rows.length,original.length);
  for (const [j,{n,index,q,ms}] of rows.entries()) {
    checkPair(ms);
    assert.deepEqual([n,index,q],[j,original[j].index,original[j].q]);
  }
  return ["overall","previous first","current first"].map((order,k)=>({
    order,...timingSummary(rows.filter(r=>!k || r.n%2===k-1)),
  }));
}

export function reuseTimes(rows) {
  assert.equal(rows.length,32*families.length);
  return families.map(key=>{
    const pairs=rows.filter(r=>r.key===key);
    assert.equal(pairs.length,32);
    for (const [j,{round,i,first,ms,digest}] of pairs.entries()) {
      assert.deepEqual([round,i,first],[Math.floor(j/16),j%16,(round+i)%2]);
      checkPair(ms);
      assert.match(digest,/^[a-f0-9]{64}$/);
      if (round) assert.equal(digest,pairs[i].digest,"Reversed pair changed response");
    }
    const sample=pairs.filter(r=>r.i>=2);
    return {key,...timingSummary(sample)};
  });
}

export async function pairedSearch(control) {
  const previous=await import(pathToFileURL(resolve(control,"scripts/lib/tbrain-store.mjs")));
  const current=await import("../../scripts/lib/tbrain-store.mjs");
  assert.notEqual(previous.searchArchive,current.searchArchive);
  return async (db,input,vector,first,{exclusive=false,cache=false}={})=>{
    const pages=[],ms=[];
    for (const j of [first,1-first]) {
      const reader=j?current:previous;
      const start=performance.now();
      pages[j]=await reader.searchArchive(db,"brain_dev",input,{
        embedQuery:async()=>vector,exclusive,cache:cache?new Map():null,
      });
      ms[j]=performance.now()-start;
    }
    assert.deepEqual(pages[1],pages[0]);
    return {page:pages[0],ms};
  };
}

async function run(control,host,port) {
  assert.ok(host.startsWith("/") && +port>0 && +port<=65535,"Supply a local socket directory and port");
  const {Client}=await import("pg");
  const {embedQueryCached,disposeEmbeddingModel,WEIGHTS_DTYPE}=await import("../../scripts/lib/embeddings.mjs");
  assert.equal(WEIGHTS_DTYPE,"q8");
  const compare=await pairedSearch(control);
  const db=new Client({host,port:+port,database:"tbrain_ten_million",
    options:"-c search_path=brain_dev,public -c work_mem=64MB -c statement_timeout=15000 -c default_transaction_read_only=on"});
  await db.connect();
  try {
    assert.equal((await db.query("show transaction_read_only")).rows[0].transaction_read_only,"on");
    assert.equal((await db.query("select count(*) as n from brain_dev.evidence")).rows[0].n,"10000000");
    for (let round=0;round<2;round++) for (let i=0;i<16;i++) for (const key of families) {
      const input=request(key,i);
      const vector=await embedQueryCached(input.query);
      const first=(round+i)%2;
      const {page,ms}=await compare(db,input,vector,first);
      assert.equal(new Set(page.hits.map(h=>h.episode_id)).size,20);
      const digest=createHash("sha256").update(JSON.stringify(page)).digest("hex");
      console.log(JSON.stringify({round,i,key,first,ms,digest}));
    }
  } finally {
    await db.end();
    await disposeEmbeddingModel();
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const args=process.argv.slice(2);
  if (!args.length) {
    const scale=load("reuse-times"),repeat=load("reuse-repeat");
    assert.deepEqual(scale.map(r=>r.digest),repeat.map(r=>r.digest));
    console.table(reuseTimes(scale));
    console.table(reuseTimes(repeat));
    console.table(conversationTimes(load("reuse-locomo")));
    console.table(conversationTimes(load("reuse-fresh")));
  } else {
    assert.equal(args.length,3,"Supply the previous checkout, local socket directory and port");
    await run(...args);
  }
}
