import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load } from "./score.mjs";
import { namedSummary, namedProbes } from "./compare-named.mjs";

// Compare both permutations against the same ten unscored passages.
// The first hit and the minimum page length are independent of the
// preference for another message from the same speaker.
export function supportSummary(changes=load("brief-support"),probes=load("brief-support-probes")) {
  const before=load("brief-rerank");
  const baseline=load("named");
  assert.equal(changes.length,baseline.length);
  assert.equal(before.length,baseline.length);
  const rows=changes.map(([index,q,count,order],i)=>{
    const ref=baseline[i];
    const [history,question,size,prior]=before[i];
    assert.deepEqual([index,q],[ref.index,ref.q]);
    assert.deepEqual([index,q,order[0]],[history,question,prior[0]]);
    if (size>=3) assert.equal(order[1],prior[1]);
    assert.ok(count<=size && count>=Math.min(size,3));
    return {...ref,old:[size,prior],current:[count,order]};
  });
  const summary=namedSummary(rows,[
    ["first",r=>r.index===0],["development",r=>r.index>0 && r.index<6],["last four",r=>r.index>=6],
  ]);
  const costs=namedProbes(rows,probes,load("brief-rerank-probes"));
  return {summary,costs};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(!files.length || files.length===2);
  const {summary,costs}=supportSummary(...files.map(f=>readFileSync(f,"utf8").trim().split("\n").map(JSON.parse)));
  console.table(summary);
  console.table(costs);
}
