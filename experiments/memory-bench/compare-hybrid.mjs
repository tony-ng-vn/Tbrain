import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load, metrics } from "./score.mjs";

export function compareHybrid(rows) {
  const baseline = new Map(load("episodes").map(row=>[row.id,row]));
  const types = new Map(load("longmemeval").map(row=>[row.id,row.type]));
  assert.equal(rows.length,baseline.size);
  assert.equal(new Set(rows.map(row=>row.id)).size,rows.length);
  for (const row of rows) {
    const old = baseline.get(row.id);
    assert.equal(row.split,old.split);
    assert.deepEqual(row.gold,old.gold);
    assert.deepEqual(row.episodes,old.episodes);
    assert.ok(Number.isSafeInteger(row.indexed) && row.indexed>0 && row.indexed<=row.passages);
    assert.ok(row.hybrid.length<=20 && row.hybrid.every(i=>Number.isSafeInteger(i) && i>=0));
    if (row.episodes.length) assert.equal(row.hybrid[0],row.episodes[0]);
  }
  return ["overall","dev","reserved",...new Set(types.values())].map(group=>{
    const part = rows.filter(r=>group==="overall" || group===r.split || group===types.get(r.id));
    const sum = f => part.reduce((n,r)=>n+Number(f(r)),0);
    const all = (r,k=5) => metrics(r.gold,r.hybrid,k).all;
    const old = r => metrics(r.gold,r.episodes,5).all;
    return {group,n:part.length,before:sum(old),after:sum(r=>all(r)),
      gains:sum(r=>all(r)>old(r)),losses:sum(r=>all(r)<old(r)),
      any5:sum(r=>metrics(r.gold,r.hybrid,5).any),all10:sum(r=>all(r,10)),all20:sum(r=>all(r,20)),
      ceiling5:sum(r=>r.gold.length<=5 && all(r,20)),citations:sum(r=>r.hybrid.length),
      indexed:sum(r=>r.indexed),passages:sum(r=>r.passages)};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const rows = process.argv[2]
    ? readFileSync(process.argv[2],"utf8").trim().split("\n").map(line=>JSON.parse(line))
    : load("hybrid");
  console.table(compareHybrid(rows));
}
