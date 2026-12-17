// Compare physical copies of the same synthetic archive. Only the second
// database has the optional partial index. No writes or reusable rankings.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { load } from "./score.mjs";

const requests=[
  ["literal","literal","ceramic","user"],
  ["episodes","episodes","ceramic","user"],
  ["hybrid","hybrid","ceramic","user"],
  ["blend","blend","ceramic","user"],
  ["passages","passages","ceramic","user"],
  ["topic","blend","track3 topic3","user"],
  ["selective","blend","track3 case3","user"],
  ["assistant","blend","track3 case3","assistant"],
  ["unfiltered","blend","ceramic",null],
];
const runs=6,iterations=6;
const median=values=>{
  const sorted=values.toSorted((a,b)=>a-b);
  return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
};

const controls=requests.slice(-2);

export function userIndexSummary(rows=load("user-index"),controlsOnly=false) {
  const cases=controlsOnly?controls:requests;
  assert.equal(rows.length,(runs*iterations+2)*cases.length);
  return cases.map(([key])=>{
    const pairs=rows.filter(r=>r.key===key);
    assert.equal(pairs.length,runs*iterations+2);
    for (const [j,{run,i,first,ms,digest}] of pairs.entries()) {
      const group=j<2?-1:Math.floor((j-2)/iterations);
      const pos=j<2?j:(j-2)%iterations;
      assert.deepEqual([run,i,first],[group,pos,(pos+group+2)%2]);
      assert.match(digest,/^[a-f0-9]{64}$/);
      assert.equal(digest,pairs[0].digest);
      assert.ok(ms.length===2 && ms.every(t=>Number.isFinite(t)&&t>0));
    }
    const measured=pairs.slice(2);
    function stats(side) {
      const times=measured.map(r=>r.ms[side]).sort((a,b)=>a-b);
      const perRun=Array.from({length:runs},(_,j)=>median(measured.filter(r=>r.run===j).map(r=>r.ms[side])));
      return [median(perRun),Math.min(...perRun),Math.max(...perRun),times[Math.ceil(.95*times.length)-1]]
        .map(t=>+t.toFixed(2));
    }
    return {key,n:measured.length,before:stats(0),after:stats(1),faster:measured.filter(r=>r.ms[0]>r.ms[1]).length};
  });
}

async function measure(host,port,copy,flag) {
  assert.ok(flag===undefined || flag==="--controls");
  assert.ok(host.startsWith("/") && +port>0 && +port<=65535);
  assert.match(copy,/^tbrain_role_[a-z0-9_]+$/);
  assert.equal(process.env.BRAIN_SCHEMA,"brain_dev");
  const {Client}=await import("pg");
  const {productionTbrainServices}=await import("../../scripts/tbrain-mcp.mjs");
  const {embedQuery,disposeEmbeddingModel,WEIGHTS_DTYPE}=await import("../../scripts/lib/embeddings.mjs");
  assert.equal(WEIGHTS_DTYPE,"q8");
  const readers=[],clients=[];
  try {
    for (const database of ["tbrain_ten_million",copy]) {
      const db=new Client({host,port:+port,database,options:"-c search_path=brain_dev,public -c work_mem=64MB -c statement_timeout=15000 -c default_transaction_read_only=on"});
      await db.connect();
      clients.push(db);
      assert.equal((await db.query("show transaction_read_only")).rows[0].transaction_read_only,"on");
      const {rows:[row]}=await db.query(`select count(*) as n,count(embedding) as vectors,
        to_regclass('brain_dev.evidence_user_fts_idx') is not null as indexed from brain_dev.evidence`);
      assert.deepEqual(row,{n:"10000000",vectors:"100000",indexed:database===copy});
      const cache=new Map();
      const service=productionTbrainServices({}, {pool:{withClient:fn=>fn(db)},embedQuery,searchCache:cache});
      readers.push(async input=>{
        cache.clear();
        const start=performance.now();
        const page=await service.searchArchive(input);
        const ms=performance.now()-start;
        assert.equal(db.getTransactionStatus(),"I");
        assert.equal(page.hits.length,20);
        if (input.role) assert.ok(page.hits.every(h=>h.role===input.role));
        return {page,ms};
      });
    }
    for (let run=-1;run<runs;run++) for (let i=0;i<(run<0?2:iterations);i++) {
      for (const [key,mode,query,role] of flag?controls:requests) {
        const first=(i+run+2)%2,results=[];
        for (const side of [first,1-first]) results[side]=await readers[side]({query,mode,role,limit:20});
        assert.deepEqual(results[0].page,results[1].page);
        const digest=createHash("sha256").update(JSON.stringify(results[0].page)).digest("hex");
        console.log(JSON.stringify({run,i,key,first,ms:results.map(r=>r.ms),digest}));
      }
    }
  } finally {
    await Promise.all(clients.map(db=>db.end()));
    await disposeEmbeddingModel();
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (process.argv.length===2) {
    for (const list of [userIndexSummary(),userIndexSummary(load("user-index-controls"),true)]) {
      console.table(list.map(r=>({...r,before:r.before.join(" / "),after:r.after.join(" / ")})));
    }
  }
  else {
    assert.ok(process.argv.length>=5 && process.argv.length<=6,"Supply the local socket directory, port and indexed database copy");
    await measure(...process.argv.slice(2));
  }
}
