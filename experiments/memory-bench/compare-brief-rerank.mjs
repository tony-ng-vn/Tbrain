import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load } from "./score.mjs";
import { namedSummary, namedProbes } from "./compare-named.mjs";

// The live runner checks both readers against the same ten ordinary
// citations. Store only the additional permutation and first-page size.
export function rerankedBrief(changes=load("brief-rerank"),probes=load("brief-rerank-probes")) {
  const baseline=load("named");
  assert.equal(changes.length,baseline.length);
  const rows=changes.map(([index,q,count,order],i)=>{
    const ref=baseline[i];
    assert.deepEqual([index,q],[ref.index,ref.q]);
    if (count!==2 && count!==Math.max(3,ref.current[0])) assert.deepEqual([count,order],ref.current);
    return {...ref,old:ref.current,current:[count,order]};
  });
  const summary=namedSummary(rows,[
    ["first",r=>r.index===0],["development",r=>r.index>0 && r.index<6],["last four",r=>r.index>=6],
  ]);
  const previous=load("named-probes");
  const costs=namedProbes(rows,probes,previous);
  return {summary,costs};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2).map(f=>readFileSync(f,"utf8").trim().split("\n").map(JSON.parse));
  const {summary,costs}=rerankedBrief(...files);
  console.table(summary);
  console.table(costs);
}
