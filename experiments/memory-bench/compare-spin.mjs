// Keep only timing differences after checking all answers against the
// previously published replay. Repeat the same settings in reverse order.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { probeSummary } from "./probe-bench.mjs";
import { load } from "./score.mjs";

const modes=["passages","brief","blend","deep"];
const order=["before-2","after-6","after-2","before-6"];
const settings=[...order,...order.toReversed()];

export function collectTimings(runs) {
  const control=load("brief-rerank-probes");
  assert.equal(runs.length,settings.length);
  for (const rows of runs) {
    probeSummary(rows);
    for (const [i,row] of rows.entries()) {
      for (const mode of modes) assert.deepEqual(row[mode].ids,control[i][mode].ids);
    }
  }
  return control.map(({q},i)=>[q,...runs.map(rows=>modes.map(mode=>rows[i][mode].ms))]);
}

export function spinSummary(times=load("spin")) {
  const control=load("brief-rerank-probes");
  assert.deepEqual(times.map(r=>r[0]),control.map(r=>r.q));
  return settings.map((setting,j)=>{
    const rows=times.map(([q,...runs],i)=>{
      assert.equal(runs.length,settings.length);
      assert.equal(runs[j].length,modes.length);
      const row={q};
      for (const [k,mode] of modes.entries()) row[mode]={...control[i][mode],ms:runs[j][k]};
      return row;
    });
    const costs=probeSummary(rows);
    return {setting,...Object.fromEntries(costs.map(c=>[c.name,[c.searchP50Ms,c.searchP95Ms]])),
      timely:costs.find(c=>c.name==="brief").timely};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  if (files.length) {
    const runs=files.map(f=>readFileSync(f,"utf8").trim().split("\n").map(JSON.parse));
    for (const row of collectTimings(runs)) console.log(JSON.stringify(row));
  } else console.table(spinSummary());
}
