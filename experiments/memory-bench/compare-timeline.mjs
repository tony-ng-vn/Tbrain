import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load } from "./score.mjs";
import { applyOrders } from "./compare-adjacent.mjs";
import { scoreCases } from "./compare-wide.mjs";

// The previous ordering uniquely determines the rest of the page.
export function timelineOrder(before,first) {
  assert.ok(Array.isArray(first) && first.length===5 && first[0]===before[0]);
  assert.deepEqual(first,before.slice(0,10).filter(i=>first.includes(i)));
  assert.notDeepEqual(first,before.slice(0,5));
  return first.concat(before.filter(i=>!first.includes(i)));
}

export function compareTimeline(mode,index,replay) {
  assert.ok(["wide","blend"].includes(mode) && ["opening","expanded"].includes(index));
  const blend=mode==="blend";
  const old=blend ? applyOrders(load("blend-"+index),load("adjacent-"+index)) : load("counts-"+index);
  const changes=load("timeline-"+mode+"-"+index);
  const updates=new Map(changes.map(({id,first})=>[id,first]));
  assert.equal(updates.size,changes.length);
  const labels=new Map(load("users").map(r=>[r.id,r]));
  const baseline=load("wide-"+index);
  assert.equal(baseline.length,470);
  assert.equal(old.length,470);
  assert.equal(new Set(old.map(r=>r.id)).size,470);
  if (replay) assert.equal(replay.length,470);
  const cases=baseline.map(({id,wide,standard},i)=>{
    const {split,gold,supporting}=labels.get(id);
    const {order:before,mixed}=old[i];
    assert.equal(id,old[i].id);
    assert.deepEqual([...before].sort((a,b)=>a-b),wide.map((_,j)=>j));
    const order=updates.has(id) ? timelineOrder(before,updates.get(id)) : before;
    updates.delete(id);
    if (replay) assert.deepEqual(replay[i],blend ? {id,wide,mixed,order} : {id,standard,wide,order},id);
    return {split,gold,supporting,previous:before.map(j=>wide[j]),ranked:order.map(j=>wide[j])};
  });
  assert.equal(updates.size,0,"Unknown question");
  // Even a perfect choice of the other four cannot recover a missing
  // session outside the ten or make six required sessions fit in five.
  const ceiling=cases.filter(({ranked,gold})=>{
    const sessions=ranked.slice(0,10).map(([i])=>i);
    return new Set([sessions[0],...gold]).size<=5 && gold.every(i=>sessions.includes(i));
  }).length;
  return {changed:changes.length,ceiling,scores:scoreCases(index,cases,[true],[3,5,10])};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(!files.length || files.length===4,"Supply both wide replays followed by both blend replays");
  for (const mode of ["wide","blend"]) for (const index of ["opening","expanded"]) {
    const replay=files.length ? readFileSync(files.shift(),"utf8").trim().split("\n").map(JSON.parse) : null;
    const {changed,ceiling,scores}=compareTimeline(mode,index,replay);
    console.log(mode,index,changed,"changes, top-five ceiling",ceiling);
    console.table(scores.filter(r=>r.group==="overall" || (r.unit==="session" && r.k===5)));
  }
}
