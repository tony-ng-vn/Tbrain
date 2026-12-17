import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {load} from "./score.mjs";

const first=process.argv[3]==="--retry" ? 2 : 3;
const rows=readFileSync(process.argv[2],"utf8").trim().split("\n").map(line=>JSON.parse(line));
const control=new Map(load("episodes").map(r=>[r.id,r]));
assert.equal(rows.length,470);
let checked=0;
for (const row of rows) {
  const old=control.get(row.id);
  assert.ok(control.delete(row.id));
  assert.deepEqual(row.gold,old.gold);
  assert.equal(row.split,old.split);
  assert.deepEqual(row.single,old.episodes.slice(0,first+3));
  checked+=row.single.length+row.repeat.length+row.skip.length;
  for (const key of ["repeat","skip"]) {
    assert.ok(row[key].length<=3);
    row[key]=row.single.slice(0,first).concat(row[key]);
  }
  assert.equal(row.skip.length,new Set(row.skip).size);
}
const complete=(row,arm)=>row.gold.every(i=>row[arm].includes(i));
for (const split of ["all","dev","reserved"]) {
  const data=rows.filter(r=>split==="all"||r.split===split);
  for (const arm of ["single","repeat","skip"]) {
    const count=test=>data.filter(test).length;
    const sum=fn=>data.reduce((n,r)=>n+fn(r),0);
    console.log(JSON.stringify({split,arm,n:data.length,
      hits:sum(r=>r[arm].length),distinct:sum(r=>new Set(r[arm]).size),
      any:count(r=>r.gold.some(i=>r[arm].includes(i))),complete:count(r=>complete(r,arm)),
      gains:count(r=>complete(r,arm)&&!complete(r,"repeat")),
      losses:count(r=>!complete(r,arm)&&complete(r,"repeat"))}));
  }
}
console.log({checked});
