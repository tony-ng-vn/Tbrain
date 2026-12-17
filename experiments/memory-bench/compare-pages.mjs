// Every timed group fetches twenty positions or all available results.
// Verify each position against the stored full deep ranking before warmup.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { depthControl, depthOrder } from "./compare-depth.mjs";
import { timingSummary } from "./compare-reuse.mjs";
import { load } from "./score.mjs";

export function pageTimes(samples=load("overlap-pages")) {
  const control=depthControl("locomo");
  const changes=load("depth-locomo");
  const widths=[1,2,4];
  assert.equal(samples.length,Math.ceil(control.length/23)*widths.length);
  const cases=samples.map(({index,q,ids,pages,first,ms,embeddings,passes},i)=>{
    const sample=Math.floor(i/3),step=i%3,k=sample*23;
    const row=control[k];
    const [history,question,positions]=changes[k];
    assert.deepEqual([history,question],[row.index,row.q]);
    assert.deepEqual([index,q,pages,first],[row.index,row.q,widths[(sample+step)%3],(sample+step)%2]);
    assert.deepEqual(ids,depthOrder(row.order,positions).slice(0,20).map(j=>row.wide[j]));
    assert.ok(ms.length===2 && ms.every(t=>Number.isFinite(t) && t>0));
    assert.ok(embeddings.length===2 && passes.length===2);
    assert.ok(embeddings.every(n=>Number.isInteger(n) && n>=1 && n<=pages));
    assert.ok(passes.every(n=>Number.isInteger(n) && n>=1 && n<=pages*3));
    return {sample,index,pages,ms,embeddings,passes};
  }).filter(r=>r.sample>=4);
  const result=[];
  for (const group of ["overall","first six","last four"]) {
    for (const pages of widths) {
      const part=cases.filter(r=>r.pages===pages && (group==="overall" || (r.index<6)===(group==="first six")));
      const sum=(key,j)=>part.reduce((s,r)=>s+r[key][j],0);
      const summary=timingSummary(part);
      result.push({group,pages,...summary,ratio:+(summary.before/summary.after).toFixed(2),
        twice:part.filter(r=>r.ms[0]>=2*r.ms[1]).length,
        oldEmbeddings:sum("embeddings",0),newEmbeddings:sum("embeddings",1),
        oldPasses:sum("passes",0),newPasses:sum("passes",1)});
    }
  }
  return result;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const file=process.argv[2];
  if (file) console.table(pageTimes(readFileSync(file,"utf8").trim().split("\n").map(JSON.parse)));
  else for (const name of ["overlap-serial","overlap-pages"]) {
    console.log(name);
    console.table(pageTimes(load(name)));
  }
}
