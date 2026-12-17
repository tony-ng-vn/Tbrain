// Compare the same agent steps on the disposable ten-million-passage fixture.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import * as current from "../../scripts/lib/tbrain-store.mjs";

function timingSummary(sample) {
  const percentile=(column,q)=>{
    const values=sample.map(r=>r.ms[column]).sort((a,b)=>a-b);
    return +values[Math.ceil(values.length*q)-1].toFixed(2);
  };
  return {n:sample.length,before:percentile(0,.5),after:percentile(1,.5),
    p95Before:percentile(0,.95),p95After:percentile(1,.95),
    faster:sample.filter(r=>r.ms[1]<r.ms[0]).length};
}

const [host,port,control]=process.argv.slice(2);
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535 && control);
const previous=await import(pathToFileURL(resolve(control,"scripts/lib/tbrain-store.mjs")));
const client=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
const fail=()=>assert.fail("Unexpected inference");
async function run(api,n) {
  const search=(item,scope)=>api.searchArchive(client,"brain_dev",
    {mode:"exact",limit:5,query:"item"+item,...scope},{embedQuery:fail,scorePassages:fail});
  const start=performance.now();
  const first=await search(n);
  const anchor=performance.now();
  const episode_id=first.hits[0].episode_id;
  const next=await search(n+139,api===current ? {episode_id} : {});
  const follow=performance.now();
  const [hit]=next.hits;
  const read=await api.readEvidence(client,"brain_dev",{...hit.read.arguments,context:0});
  const end=performance.now();
  for (const [page,item] of [[first,n],[next,n+139]]) {
    assert.equal(page.hits.length,1);
    assert.equal(page.next_offset,null);
    assert.equal(page.hits[0].episode_id,episode_id);
    assert.ok(page.hits[0].text.includes("item"+item));
  }
  assert.ok(episode_id);
  assert.notEqual(first.hits[0].id,hit.id);
  assert.equal(read.evidence.id,hit.id);
  assert.equal(read.evidence.text,hit.text);
  return {anchor:anchor-start,follow:follow-anchor,read:end-follow,total:end-start,
    bytes:Buffer.byteLength(JSON.stringify([first,next,read])),response:[first,next,read]};
}
await client.connect();
try {
  await client.query("begin isolation level repeatable read read only");
  assert.equal((await client.query("select count(*) as n from brain_dev.evidence")).rows[0].n,"10000000");
  const rows=[];
  for (let pass=0;pass<2;pass++) for (let i=0;i<20;i++) {
    const n=1000007+400601*i;
    const order=(i+pass)%2;
    const arms=[];
    for (const k of [order,1-order]) arms[k]=await run(k ? current : previous,n);
    assert.deepEqual(arms[0].response,arms[1].response);
    const digest=createHash("sha256").update(JSON.stringify(arms[0].response)).digest("hex");
    if (pass) assert.equal(digest,rows[i].digest);
    const row={pass,i,order,digest,bytes:arms[0].bytes};
    for (const key of ["anchor","follow","read","total"]) row[key]=arms.map(a=>+a[key].toFixed(4));
    console.log(JSON.stringify(row));
    rows.push(row);
  }
  for (const key of ["anchor","follow","read","total"]) {
    console.error(key,timingSummary(rows.map(r=>({ms:r[key]}))));
  }
  await client.query("rollback");
} finally {
  await client.end();
}
