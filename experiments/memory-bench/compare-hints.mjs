import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {load,metrics} from "./score.mjs";

const rows=readFileSync(process.argv[2],"utf8").trim().split("\n").map(line=>JSON.parse(line));
const baseline=new Map(load("episodes").map(r=>[r.id,r]));
assert.equal(rows.length,470);
let checked=0;
for (const r of rows) {
  const control=baseline.get(r.id);
  assert.ok(baseline.delete(r.id));
  assert.equal(r.split,control.split);
  assert.deepEqual(r.gold,control.gold);
  assert.deepEqual(r.episodes,control.episodes.slice(0,10));
  assert.equal(Boolean(r.appended),Boolean(r.hinted));
  for (const ids of [r.episodes,r.appended,r.hinted].filter(Boolean)) {
    assert.ok(ids.length<=10 && ids.every(i=>Number.isInteger(i)&&i>=0));
    assert.equal(new Set(ids).size,ids.length);
    checked+=ids.length;
  }
}
const score=(r,arm,k=5)=>metrics(r.gold,r[arm]??r.episodes,k);
const report=[];
for (const split of ["all","dev","reserved"]) {
  const data=rows.filter(r=>split==="all" || r.split===split);
  for (const arm of ["episodes","appended","hinted"]) {
    const count=test=>data.filter(test).length;
    report.push({split,arm,n:data.length,expanded:count(r=>r.hinted),
      all5:count(r=>score(r,arm).all),any5:count(r=>score(r,arm).any),
      all10:count(r=>score(r,arm,10).all),any1:count(r=>score(r,arm,1).any),
      gains:count(r=>score(r,arm).all&&!score(r,"episodes").all),
      losses:count(r=>!score(r,arm).all&&score(r,"episodes").all)});
  }
}
console.table(report);
console.log({checked});
