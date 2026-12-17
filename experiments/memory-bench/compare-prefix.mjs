import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { depthControl, depthOrder } from "./compare-depth.mjs";
import { timingSummary } from "./compare-reuse.mjs";
import { load } from "./score.mjs";

export function prefixTimes(samples=load("prefix-times")) {
  const control=depthControl("locomo"),changes=load("depth-locomo");
  assert.equal(samples.length,2*Math.ceil(control.length/9));
  const timed=samples.map(({index,q,limit,first,ids,ranked,ms},i)=>{
    const sample=Math.floor(i/2),k=sample*9;
    const row=control[k];
    const [history,question,positions]=changes[k];
    assert.deepEqual([history,question],[row.index,row.q]);
    assert.deepEqual([index,q,limit,first],[history,question,i%2?10:1,(sample+1-i%2)%2]);
    assert.deepEqual(ids,depthOrder(row.order,positions).slice(0,limit).map(j=>row.wide[j]));
    assert.ok(Array.isArray(ms) && ms.length===2 && ms.every(t=>Number.isFinite(t) && t>0));
    assert.ok(limit===10 || [0,1].includes(ranked[0]));
    assert.deepEqual(ranked,[limit===10?1:ranked[0],0]);
    return {limit,ms,repeat:ranked[0]};
  }).slice(8);
  return [1,10].map(limit=>{
    const rows=timed.filter(r=>r.limit===limit);
    const summary=timingSummary(rows);
    return {limit,...summary,speedup:+(summary.before/summary.after).toFixed(2),
      twice:rows.filter(r=>r.ms[0]>=2*r.ms[1]).length,
      avoided:rows.filter(r=>r.repeat).length};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const file=process.argv[2];
  console.table(prefixTimes(file?readFileSync(file,"utf8").trim().split("\n").map(JSON.parse):undefined));
}
