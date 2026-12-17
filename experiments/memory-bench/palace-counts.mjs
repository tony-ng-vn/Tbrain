import assert from "node:assert/strict";
import { load } from "./score.mjs";

export function palaceCounts(rows=load("mempalace-support")) {
  const eligible=load("locomo-labels");
  const counts=[];
  let hybrid=0,raw=0;
  assert.equal(rows.length,1986);
  assert.equal(new Set(rows.map(([i,q])=>i+"/"+q)).size,rows.length);
  for (const [index,q,n,strict,h,a,r,b] of rows) {
    for (const [total,x,y] of [[n,h,r],[strict,a,b]]) {
      assert.ok([total,x,y].every(k=>Number.isInteger(k) && k>=0 && k<=total));
    }
    hybrid+=n?h/n:1;
    raw+=n?r/n:1;
    if (!strict) continue;
    const row=eligible[counts.length];
    assert.deepEqual([index,q,strict],[row.index,row.q,row.gold.length]);
    counts.push({hybrid:a,raw:b});
  }
  assert.equal(counts.length,1978);
  assert.equal(+(100*hybrid/rows.length).toFixed(1),88.9);
  assert.equal(+(100*raw/rows.length).toFixed(1),60.3);
  return counts;
}
