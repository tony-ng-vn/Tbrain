// Run the same search as a new MCP request with no reusable ranking.
// Reverse the first reader for each question on the second pass.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { pairedSearch, timingSummary, conversationTimes } from "./compare-reuse.mjs";
import { load } from "./score.mjs";

const inputs=[
  ["selective","blend","track3 case3"],
  ["topic","blend","track3 topic3"],
  ["rotating","blend",i=>"track"+(3+i*17)+" topic"+(3+i*17)],
  ["broad","blend","track3 ceramic"],
  ["hybrid","hybrid","ceramic"],
  ["episodes","episodes","ceramic"],
  ["literal","literal","ceramic"],
  ["role","blend","ceramic","user"],
];

export function scanTimes(rows,reverse=false) {
  assert.equal(rows.length,inputs.length*32);
  return inputs.map(([key])=>{
    const pairs=rows.filter(r=>r.key===key);
    assert.equal(pairs.length,32);
    for (const [j,{i,round,first,digest,ms}] of pairs.entries()) {
      assert.deepEqual([i,round,first],[j%16,Math.floor(j/16),(i+round+Number(reverse))%2]);
      assert.match(digest,/^[a-f0-9]{64}$/);
      assert.ok(ms.length===2 && ms.every(x=>Number.isFinite(x) && x>0));
      if (round) assert.equal(digest,pairs[i].digest);
      if (key!=="rotating") assert.equal(digest,pairs[0].digest);
    }
    const measured=pairs.filter(r=>r.i>=2);
    return {key,...timingSummary(measured),
      fasterWhenFirst:measured.filter(r=>r.first===1 && r.ms[1]<r.ms[0]).length};
  });
}

async function run(control,host,port,flag) {
  assert.ok(host.startsWith("/") && +port>0 && +port<=65535);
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
    for (let round=0;round<2;round++) for (let i=0;i<16;i++) for (const [key,mode,terms,role] of inputs) {
      const query=typeof terms==="function"?terms(i):terms;
      const vector=await embedQueryCached(query);
      const first=(round+i+Number(flag==="--reverse"))%2;
      const {page,ms}=await compare(db,{query,mode,role,limit:20},vector,first,{exclusive:true,cache:true});
      assert.equal(db.getTransactionStatus(),"I");
      assert.equal(page.hits.length,20);
      if (role) assert.ok(page.hits.every(h=>h.role===role));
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
    const original=load("scans"),reversed=load("scans-reversed");
    assert.deepEqual(reversed.map(r=>r.digest),original.map(r=>r.digest));
    console.table(scanTimes(original));
    console.table(scanTimes(reversed,true));
    console.table(conversationTimes(load("scans-locomo")));
  } else {
    assert.ok(args.length===3 || (args.length===4 && args[3]==="--reverse"),
      "Supply the previous checkout, local socket directory, port and optional --reverse");
    await run(...args);
  }
}
