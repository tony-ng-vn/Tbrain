import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const [before,after]=process.argv.slice(2).map(file=>readFileSync(file,"utf8").trim().split("\n").map(line=>JSON.parse(line)));
assert.equal(before.length,470);
assert.equal(new Set(before.map(r=>r.id)).size,470);
assert.deepEqual(before.map(r=>[r.id,r.answers]),after.map(r=>[r.id,r.answers]));
for (const mode of ["messages","episodes"]) {
  for (const k of [1,3,5]) {
    const hit=r=>r[mode].slice(0,k).some(i=>r.answers.includes(i));
    console.log({mode,k,before:before.filter(hit).length,after:after.filter(hit).length,
      gained:after.filter((r,i)=>hit(r)&&!hit(before[i])).length,
      lost:after.filter((r,i)=>!hit(r)&&hit(before[i])).length});
  }
}
