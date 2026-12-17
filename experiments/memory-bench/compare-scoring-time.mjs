import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { goals, load } from "./score.mjs";

export function batchTiming(rows=load("batch-times")) {
  const questions=load("probe-questions");
  assert.equal(questions.length,120);
  assert.equal(rows.length,2*questions.length);
  const probes=load("single-probes");
  const deadline=goals().find(r=>r.group==="Agent Memory Bench conv-26" && r.metric==="searchP95Ms").goal;
  const complete=questions.map(({q,gold,adversarial},i)=>{
    assert.equal(probes[i].q,q);
    return !adversarial && gold.length>0 && gold.every(id=>probes[i].brief.ids.includes(id));
  });
  const summaries=[];
  for (const pass of [0,1]) {
    const run=rows.slice(pass*120,(pass+1)*120);
    for (const [i,[q,first,...pairs]] of run.entries()) {
      assert.equal(q,questions[i].q);
      assert.equal(first,(i+pass)%2);
      assert.equal(pairs.length,3);
      for (const pair of pairs) {
        assert.ok(Array.isArray(pair) && pair.length===2 && pair.every(ms=>Number.isFinite(ms) && ms>0));
      }
    }
    for (const [j,mode] of ["brief (2)","hybrid (2)","brief (3)"].entries()) {
      const pairs=run.map(r=>r[j+2]);
      const stats={pass,mode,faster:pairs.filter(([a,b])=>a>b).length};
      for (const [k,version] of ["before","after"].entries()) {
        const ordered=pairs.map(p=>p[k]).sort((a,b)=>a-b);
        stats[version+"Median"]=+((ordered[59]+ordered[60])/2).toFixed(2);
        stats[version+"P95"]=+ordered[113].toFixed(2);
        if (j!==1) stats[version+"Timely"]=pairs.filter((p,i)=>complete[i] && p[k]<=deadline).length;
      }
      summaries.push(stats);
    }
  }
  return summaries;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const file=process.argv[2];
  console.table(batchTiming(file ? readFileSync(file,"utf8").trim().split("\n").map(JSON.parse) : undefined));
}
