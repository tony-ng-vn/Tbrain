import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { checked, interval, summarizePairs } from "./compare-indexing.mjs";
import { load, metrics } from "./score.mjs";

// Each change stores two zero-based positions in the previous ranking.
export function promoteMessages(before,slots,window) {
  assert.ok(Array.isArray(slots) && slots.length===2 && slots.every(Number.isInteger));
  assert.ok(slots[0]>=3 && slots[0]<slots[1] && slots[1]<Math.min(window,before.length));
  assert.notDeepEqual(slots,[3,4]);
  const first=[...before.slice(0,3),...slots.map(i=>before[i])];
  return first.concat(before.filter((_,i)=>i>=3 && !slots.includes(i)));
}

export function selectMessages(before,slots) {
  const selected=promoteMessages(before,slots,10);
  const represented=new Set(selected.slice(0,5).map(([s])=>s));
  assert.ok(before.slice(0,5).every(([s])=>represented.has(s)));
  return selected;
}

export function compareCountMessages(changes,opening,expanded) {
  const discussions=new Map(load("discussions").map(r=>[r.id,r]));
  const controls=new Map();
  for (const [index,name] of [["opening","events"],["expanded","users"]]) {
    controls.set(index,checked(load(name).map(r=>({...r,citations:discussions.get(r.id)?.[index] ?? r.citations}))));
  }
  return compareMessagePairs(controls,5,changes,opening,expanded);
}

export function compareMessagePairs(controls,cap,changes,opening,expanded,{
  select=selectMessages,depths=[3,5,10,20,50],
}={}) {
  const updates=new Map(changes.map(r=>[r.index+"/"+r.id,r.slots]));
  assert.equal(updates.size,changes.length);
  const pairs=[],coverage=[];
  for (const [index,replay] of [["opening",opening],["expanded",expanded]]) {
    const before=controls.get(index);
    const expected=[],counts={index,changed:0,sessionsBefore:0,sessionsAfter:0,ndcgBefore:0,ndcgAfter:0};
    for (const [id,row] of before) {
      const key=index+"/"+id;
      const citations=updates.has(key) ? select(row.citations,updates.get(key)) : row.citations;
      if (updates.delete(key)) counts.changed++;
      expected.push({...row,citations});
      const sessions=new Set(row.supporting.map(([s])=>s));
      for (const [suffix,list] of [["Before",row.citations],["After",citations]]) {
        const seen=new Set(list.slice(0,5).map(([s])=>s));
        counts["sessions"+suffix]+=Number([...sessions].every(s=>seen.has(s)));
        counts["ndcg"+suffix]+=metrics(row.supporting.map(String),list.map(String),5).ndcg;
      }
    }
    const after=checked(replay ?? expected,cap);
    if (replay) for (const row of expected) assert.deepEqual(after.get(row.id),row,row.id);
    pairs.push([index,before,after]);
    coverage.push({...counts,ndcgBefore:+(counts.ndcgBefore/before.size).toFixed(5),
      ndcgAfter:+(counts.ndcgAfter/before.size).toFixed(5)});
  }
  assert.equal(updates.size,0,"Unknown index or question");
  return {scores:summarizePairs(pairs,depths),coverage,
    rankings:new Map(pairs.map(([index,,rows])=>[index,rows]))};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(!files.length || files.length===2,"Supply both opening and expanded replays");
  const {scores,coverage}=compareCountMessages(load("count-messages"),...files.map(path=>
    readFileSync(path,"utf8").trim().split("\n").map(JSON.parse)));
  console.table(coverage);
  console.table(scores.filter(r=>r.k===5).map(r=>r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
}
