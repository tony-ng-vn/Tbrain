import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { load } from "./score.mjs";

const previous = new Map(load("longmemeval").map(r=>[r.id,r]));
const rows = process.argv[2]
  ? readFileSync(process.argv[2],"utf8").trim().split("\n").map(line=>JSON.parse(line))
  : load("episodes");
assert.equal(rows.length,470);
assert.equal(new Set(rows.map(r=>r.id)).size,470);
for (const row of rows) {
  const old = previous.get(row.id);
  assert.deepEqual(row.gold,old.gold);
  assert.equal(row.split, createHash("sha256").update(row.id).digest()[0]<128 ? "dev" : "reserved");
  for (const arm of ["literal","distinct","episodes"]) {
    assert.ok(row[arm].length<=(arm==="episodes"?20:10) && row[arm].every(i=>Number.isInteger(i)&&i>=0));
    if (arm!=="literal") assert.equal(new Set(row[arm]).size,row[arm].length);
  }
  row.type = old.type;
}
const all = (row,arm,k) => row.gold.every(g=>row[arm].slice(0,k).includes(g));
const report = [];
for (const subset of ["overall","dev","reserved",...new Set(rows.map(r=>r.type))]) {
  const data = rows.filter(r=>subset==="overall" || r.type===subset || r.split===subset);
  for (const arm of ["literal","distinct","episodes"]) {
    const count = test => data.filter(test).length;
    report.push({subset,arm,n:data.length,
      all5:count(r=>all(r,arm,5)),all10:count(r=>all(r,arm,10)),
      any5:count(r=>r.gold.some(i=>r[arm].slice(0,5).includes(i))),
      gains:count(r=>all(r,arm,5)&&!all(r,"distinct",5)),
      losses:count(r=>!all(r,arm,5)&&all(r,"distinct",5))});
  }
}
console.table(report);
// Even a perfect reranker cannot promote a missing session or fit six into five.
for (const depth of [5,10,20]) {
  const covered = rows.filter(r=>all(r,"episodes",depth));
  const ceiling = covered.filter(r=>r.gold.length<=5).length;
  console.log({depth,covered:covered.length,ceilingAtFive:ceiling});
}
console.log({citations:rows.reduce((n,r)=>n+r.episodes.length,0)});
