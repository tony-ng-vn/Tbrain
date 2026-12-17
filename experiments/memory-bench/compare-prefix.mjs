import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { depthControl, depthOrder } from "./compare-depth.mjs";
import { timingSummary } from "./compare-reuse.mjs";
import { load } from "./score.mjs";

function validateTime(ms) {
  assert.ok(Array.isArray(ms) && ms.length===2 && ms.every(t=>Number.isFinite(t) && t>0));
}

function followUps(rows) {
  const summary=timingSummary(rows);
  return {...summary,speedup:+(summary.before/summary.after).toFixed(2),
    twice:rows.filter(r=>r.ms[0]>=2*r.ms[1]).length,
    avoided:rows.filter(r=>r.ranked[0]).length};
}

function expansion(rows) {
  const initial=timingSummary(rows.map(r=>({ms:r.initialMs})));
  const total=timingSummary(rows.map(r=>({ms:r.ms.map((t,i)=>t+r.initialMs[i])})));
  return {initial,followUp:followUps(rows),total};
}

export function scaleTimes(rows=load("expansion-scale"),reverse=false,repeated=false) {
  // Both readers in the repeated-match experiment already reuse the page.
  // Pin each response to the earlier scale run as well as its reversed pair.
  if (repeated) {
    const key=r=>[r.key,r.round,r.i,r.digest];
    assert.deepEqual(rows.map(key),load("expansion-scale").map(key));
  }
  const groups=["case","topic","ceramic"];
  assert.equal(rows.length,32*groups.length);
  return groups.map(key=>{
    const pairs=rows.filter(r=>r.key===key);
    assert.equal(pairs.length,32);
    for (const [j,{round,i,first,ms,initialMs,digest,ranked}] of pairs.entries()) {
      assert.deepEqual([round,i,first],[Math.floor(j/16),j%16,(round+i+Number(reverse))%2]);
      validateTime(ms);
      validateTime(initialMs);
      assert.deepEqual(ranked,[repeated?0:1,0]);
      assert.match(digest,/^[a-f0-9]{64}$/);
      if (round) assert.equal(digest,pairs[i].digest);
    }
    return {key,...expansion(pairs.filter(r=>r.i>=2))};
  });
}

// Each query must run first on each reader even on its initial visit.
export function balancedTimes(rows=load("expansion-scale"),reverse=load("expansion-reverse")) {
  const groups=scaleTimes(rows);
  scaleTimes(reverse,true);
  assert.deepEqual(rows.map(r=>r.digest),reverse.map(r=>r.digest));
  return groups.map(({key})=>({key,...expansion([...rows,...reverse].filter(r=>r.key===key && r.i>=2))}));
}

export function prefixTimes(samples=load("prefix-times"),expand=false) {
  const control=depthControl("locomo"),changes=load("depth-locomo");
  assert.equal(samples.length,2*Math.ceil(control.length/9));
  const timed=samples.map(({index,q,limit,first,ids,ranked,ms,initialMs},i)=>{
    const sample=Math.floor(i/2),k=sample*9;
    const row=control[k];
    const [history,question,positions]=changes[k];
    assert.deepEqual([history,question],[row.index,row.q]);
    assert.deepEqual([index,q,limit,first],[history,question,i%2?(expand?5:10):1,(sample+1-i%2)%2]);
    assert.deepEqual(ids,depthOrder(row.order,positions).slice(0,expand?(limit===1?5:20):limit).map(j=>row.wide[j]));
    validateTime(ms);
    if (expand) validateTime(initialMs);
    assert.ok(Array.isArray(ranked) && [0,1].includes(ranked[0]));
    assert.deepEqual(ranked,[limit===1?ranked[0]:1,0]);
    return {limit,ms,initialMs,ranked};
  }).slice(8);
  return [1,expand?5:10].map(limit=>{
    const rows=timed.filter(r=>r.limit===limit);
    return {limit,...(expand?expansion(rows):followUps(rows))};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [file,option]=process.argv.slice(2);
  const read=name=>readFileSync(name,"utf8").trim().split("\n").map(JSON.parse);
  if (option==="--scale" || option==="--reverse-scale") console.log(scaleTimes(read(file),option==="--reverse-scale"));
  else if (option==="--repeated") console.log(scaleTimes(read(file),false,true));
  else if (option==="--expand") console.log(prefixTimes(read(file),true));
  else if (file) console.table(prefixTimes(read(file)));
  else {
    console.table(prefixTimes());
    const scale=load("expansion-scale"),warm=load("expansion-repeat");
    assert.deepEqual(scale.map(r=>r.digest),warm.map(r=>r.digest));
    console.log(prefixTimes(load("expansion-times"),true),scaleTimes(scale),scaleTimes(warm),scaleTimes(load("expansion-reverse"),true),balancedTimes());
  }
}
