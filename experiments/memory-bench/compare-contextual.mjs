import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { adjacentTimes, applyOrders } from "./compare-adjacent.mjs";
import { pairedLocomo } from "./compare-blend.mjs";
import { scoreCases } from "./compare-wide.mjs";
import { load } from "./score.mjs";

// Positions are relative to the first ten plain blend hits. Keep the
// candidate set, the chosen citations and the remaining suffix fixed.
export function contextualOrder(before,positions) {
  assert.deepEqual([...positions].sort((a,b)=>a-b),before.slice(0,10).map((_,i)=>i));
  return [...positions.map(i=>before[i]),...before.slice(10)];
}

export function scoreContextual(locomo=load("contextual-locomo"),expanded=load("contextual-expanded"),
  opening=load("contextual-opening"),replays=[]) {
  assert.ok(!replays.length || replays.length===3);
  const prior=applyOrders(load("locomo"),load("adjacent-locomo"));
  assert.equal(locomo.length,prior.length);
  const current=prior.map((row,i)=>{
    const [index,q,positions]=locomo[i];
    assert.deepEqual([index,q],[row.index,row.q]);
    return {...row,order:contextualOrder(row.order,positions)};
  });
  if (replays.length) assert.deepEqual(current,replays[0]);
  const users=new Map(load("users").map(r=>[r.id,r]));
  const transfer=[expanded,opening].flatMap((updates,j)=>{
    const index=j===0?"expanded":"opening";
    const wideRows=load("wide-"+index);
    const baseline=applyOrders(load("blend-"+index),load("adjacent-"+index));
    assert.equal(updates.length,470);
    if (replays.length) assert.equal(replays[j+1].length,470);
    const cases=baseline.map(({id,mixed,order:earlier},i)=>{
      assert.equal(id,updates[i][0]);
      assert.equal(id,wideRows[i].id);
      const {wide}=wideRows[i];
      const {split,gold,supporting}=users.get(id);
      const order=contextualOrder(mixed,updates[i][1]);
      if (replays.length) assert.deepEqual(replays[j+1][i],{id,wide,mixed,order});
      const ranked=order.map(k=>wide[k]);
      return {gold,split,supporting,standard:mixed.map(k=>wide[k]),wide:ranked,
        previous:earlier.map(k=>wide[k]),ranked};
    });
    // The rerank field indicates which control the new reader is compared with.
    return scoreCases(index,cases,[false,true],[1,5,10],[1,5,10]);
  });
  return {locomo:pairedLocomo(current,prior,"plain","contextual"),transfer};
}

// The timing pass must return the same rankings as the accuracy pass.
export function timedHits(pairs=load("contextual-pairs")) {
  const prior=applyOrders(load("locomo"),load("adjacent-locomo"));
  const orders=load("contextual-locomo");
  assert.equal(pairs.length,Math.ceil(prior.length/9));
  const cases=pairs.map(({index,q,ids,ms},i)=>{
    const row=prior[i*9];
    assert.deepEqual([index,q],[row.index,row.q]);
    assert.ok(ms.length===2 && ms.every(t=>Number.isFinite(t) && t>0));
    const top=rank=>rank.slice(0,10).map(j=>row.wide[j]);
    assert.deepEqual(ids,[top(row.order),top(contextualOrder(row.order,orders[i*9][2]))]);
    return {ms,hits:ids.map(list=>row.gold.includes(list[0]))};
  }).slice(4);
  return ["plain","contextual"].map((mode,i)=>{
    const times=cases.map(c=>c.ms[i]).sort((a,b)=>a-b);
    const percentile=q=>+times[Math.ceil(q*times.length)-1].toFixed(2);
    const hits=cases.filter(c=>c.hits[i]);
    return {mode,n:cases.length,median:percentile(0.5),p95:percentile(0.95),p99:percentile(0.99),
      hits:hits.length,within50:hits.filter(c=>c.ms[i]<=50).length,within100:hits.filter(c=>c.ms[i]<=100).length};
  });
}

export function contextualTimes(rows) {
  return adjacentTimes(rows).map(({adjacentMedian,adjacentP95,...rest})=>
    ({...rest,contextualMedian:adjacentMedian,contextualP95:adjacentP95}));
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const replays=process.argv.slice(2).map(p=>readFileSync(p,"utf8").trim().split("\n").map(JSON.parse));
  const {locomo,transfer}=scoreContextual(undefined,undefined,undefined,replays);
  console.table(locomo);
  console.table(transfer.filter(r=>r.group==="overall"));
  console.table(contextualTimes(load("contextual-times")));
  console.table(timedHits());
}
