import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load } from "./score.mjs";

function latency(values) {
  const sorted=values.toSorted((a,b)=>a-b);
  const mid=sorted.length/2;
  const median=(sorted[Math.floor(mid)]+sorted[Math.ceil(mid)-1])/2;
  return [median,sorted[Math.ceil(.95*sorted.length)-1]].map(t=>+t.toFixed(3));
}

export function resumeSummary(forward=load("resume"),reverse=load("resume-reversed")) {
  const probes=load("wide-passage-probes"),orders=load("wide-passages");
  assert.equal(probes.length,120);
  const summary=[];
  for (const [run,rows] of [forward,reverse].entries()) {
    assert.equal(rows.length,probes.length);
    for (const [i,{q,first,count,ids,reads,ms}] of rows.entries()) {
      const probe=probes[i];
      assert.equal(q,probe.q);
      assert.equal(first,(i+run)%2);
      const [history,question,order,,,extra]=orders[q];
      assert.deepEqual([history,question],[0,q]);
      const source=probe.passages.ids.concat(extra);
      assert.equal(new Set(ids).size,20);
      assert.deepEqual(ids,order.map(j=>source[j]));
      assert.equal(count,probe.brief.ids.length);
      assert.deepEqual(ids.slice(0,count),probe.brief.ids);
      const deferred=reads[1][0]==="rank";
      if (deferred) assert.equal(count,2);
      assert.deepEqual(reads,[["rank","rank"],[deferred?"rank":11,count+1],
        [deferred?"rank":21-count,deferred?21:21-count]]);
      assert.deepEqual(reads,forward[i].reads);
      assert.equal(ms.length,3);
      for (const pair of ms) assert.ok(pair.length===2 && pair.every(t=>Number.isFinite(t) && t>0));
    }
    for (const [group,part] of [["all",rows],["deferred",rows.filter(r=>r.reads[1][0]==="rank")]]) {
      assert.ok(part.length);
      for (const [pass,page] of ["first","repeat","continue"].entries()) {
        const pairs=part.map(r=>r.ms[pass]);
        summary.push({run,group,page,n:part.length,before:latency(pairs.map(p=>p[0])),
          after:latency(pairs.map(p=>p[1])),faster:pairs.filter(([a,b])=>b<a).length});
      }
    }
  }
  return summary;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(!files.length || files.length===2);
  console.table(resumeSummary(...files.map(f=>readFileSync(f,"utf8").trim().split("\n").map(JSON.parse))));
}
