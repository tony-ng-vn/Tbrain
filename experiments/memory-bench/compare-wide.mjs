import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { interval } from "./compare-indexing.mjs";
import { goals, load, metrics } from "./score.mjs";

const keyed=rows=>new Map(rows.map(r=>[r.id,r]));
const users=keyed(load("users"));
const openings=keyed(load("hybrid"));

function checkPairs(pairs,max) {
  assert.ok(pairs.length>0 && pairs.length<=max);
  for (const pair of pairs) {
    assert.ok(Array.isArray(pair) && pair.length===2 && pair.every(n=>Number.isSafeInteger(n) && n>=0));
  }
  assert.equal(new Set(pairs.map(([i])=>i)).size,pairs.length);
}

function checkedCases(index,rows,pool=false) {
  assert.ok(["opening","expanded"].includes(index));
  const base=index==="opening" ? openings : users;
  const sessions=keyed(load(index+"-sessions"));
  assert.equal(rows.length,470);
  assert.equal(keyed(rows).size,470);
  let reads=0,ceiling=0;
  const cases=rows.map(({id,standard,wide,order})=>{
    const {hybrid,split,gold}=base.get(id);
    const {turns,current}=sessions.get(id);
    const {supporting}=users.get(id);
    checkPairs(standard,40);
    checkPairs(wide,80);
    assert.deepEqual(standard.slice(0,20),hybrid.map((s,i)=>[s,turns[i]]),id);
    assert.deepEqual(wide.slice(0,Math.min(10,standard.length)),standard.slice(0,10),id);
    const positions=new Map(wide.map(([s],i)=>[s,i]));
    for (const pair of standard) assert.deepEqual(wide[positions.get(pair[0])],pair,id);
    assert.deepEqual([...order].sort((a,b)=>a-b),wide.map((_,i)=>i));
    assert.equal(order[0],0);
    if (pool) {
      // Only the last five model slots can come from beyond the first fifteen.
      assert.ok(order.slice(0,10).filter(i=>i>=15).length<=5);
    } else assert.ok(order.slice(0,10).every(i=>i<20));
    assert.ok(order.slice(0,40).every(i=>i<40));
    assert.ok(order.slice(40).every((i,j)=>i===j+40));
    // The reranker must retain the original first hit, even if irrelevant.
    const slots=new Set([wide[0][0],...gold]).size;
    if (slots<=5 && gold.every(s=>positions.get(s)<20)) ceiling++;
    reads+=standard.length+wide.length*2;
    return {split,gold,supporting,standard,wide,previous:current.map(i=>standard[i]),ranked:order.map(i=>wide[i])};
  });
  return {cases,reads,ceiling};
}

export function compareWide(index,rows) {
  const {cases,reads,ceiling}=checkedCases(index,rows);
  return {scores:scoreCases(index,cases,[false,true]),reads,ceiling};
}

export function scoreCases(index,cases,settings,rankedDepths=[5,10],plainDepths=[5,10,20,40,50,80]) {
  const scores=[];
  for (const unit of ["session","message"]) for (const rerank of settings) {
    // The v0.83 single-citation reranker has a pinned top ten only.
    for (const k of rerank ? rankedDepths : plainDepths) {
      const compared=cases.map(({split,gold,supporting,standard,wide,previous,ranked})=>{
        const score=pairs=>unit==="message" ? metrics(supporting.map(String),pairs.map(String),k)
          : metrics(gold,pairs.map(([i])=>i),k);
        return {split,b:score(rerank?previous:standard),a:score(rerank?ranked:wide)};
      });
      for (const group of ["overall","dev","reserved"]) {
        const part=compared.filter(r=>group==="overall" || r.split===group);
        const count=fn=>part.filter(fn).length;
        const ndcg=side=>+(part.reduce((sum,r)=>sum+r[side].ndcg,0)/part.length).toFixed(5);
        scores.push({index,unit,rerank,k,group,n:part.length,
          before:count(r=>r.b.all),after:count(r=>r.a.all),
          gains:count(r=>r.a.all>r.b.all),losses:count(r=>r.a.all<r.b.all),
          anyBefore:count(r=>r.b.any),anyAfter:count(r=>r.a.any),ndcgBefore:ndcg("b"),ndcgAfter:ndcg("a")});
      }
    }
  }
  return scores;
}

// Hold every selected passage fixed and compare just the reranking.
// Preserve one complete permutation per question, even for unchanged rows.
export function compareOpenings(index,orders,replay) {
  return compareOrders(index,load("wide-"+index),orders,replay);
}

export function compareSimilarity(index,orders,replay) {
  return compareOrders(index,load("openings-"+index),orders,replay);
}

export function comparePool(index,orders,replay) {
  return compareOrders(index,load("similarity-"+index),orders,replay,true);
}

export function compareActions(index,orders,replay) {
  const control=load("pool-"+index);
  const result=compareOrders(index,control,orders,replay,true);
  for (const [i,{id,order}] of orders.entries()) {
    assert.deepEqual(order.slice(0,5),control[i].order.slice(0,5),id);
  }
  return result;
}

export function compareCounts(index,orders,replay) {
  const control=load("actions-"+index);
  const result=compareOrders(index,control,orders,replay,true);
  // Complete permutations with an identical suffix have the same top ten.
  for (const [i,{id,order}] of orders.entries()) {
    const before=control[i].order;
    assert.deepEqual(order.slice(10),before.slice(10),id);
    const first=new Set(order.slice(0,5));
    assert.deepEqual(order.slice(0,5),before.filter(k=>first.has(k)),id);
    assert.deepEqual(order.slice(5),before.filter(k=>!first.has(k)),id);
  }
  return result;
}

// Blend can change the first hit. Compare plain and reranked readers
// separately against the same wide citations and the previous reranker.
export function compareBlend(index,orders,replay,againstBlend=false) {
  const baseline=load("wide-"+index);
  const control=load((againstBlend?"blend-":"counts-")+index);
  const {cases}=checkedCases(index,baseline);
  assert.equal(orders.length,baseline.length);
  if (replay) assert.equal(replay.length,baseline.length);
  for (const [i,{id,mixed,order}] of orders.entries()) {
    const {wide}=baseline[i];
    assert.equal(id,baseline[i].id);
    assert.equal(id,control[i].id);
    if (replay) assert.deepEqual(replay[i],{id,wide,mixed,order},id);
    for (const positions of [mixed,order]) {
      assert.deepEqual([...positions].sort((a,b)=>a-b),wide.map((_,j)=>j));
    }
    assert.equal(order[0],mixed[0]);
    assert.deepEqual(order.slice(40),mixed.slice(40));
    cases[i].standard=againstBlend ? control[i].mixed.map(j=>wide[j]) : wide;
    cases[i].wide=mixed.map(j=>wide[j]);
    cases[i].previous=control[i].order.map(j=>wide[j]);
    cases[i].ranked=order.map(j=>wide[j]);
  }
  return scoreCases(index,cases,[false,true],[1,5,10,20,40],[1,5,10,20,40]);
}

// These are numerical targets only. The external readers were not rerun.
export function sessionTargets(scores) {
  const targets=new Map(goals().filter(r=>r.group==="LongMemEval-S cleaned retrieval")
    .map(r=>[r.metric,r]));
  const rows=[];
  for (const {unit,group,k,index,n,after,anyAfter,ndcgAfter} of scores) {
    if (unit!=="session" || group!=="overall" || ![5,10].includes(k)) continue;
    for (const [metric,measured] of [["all"+k,after],["any"+k,anyAfter],["ndcg"+k,ndcgAfter]]) {
      const reference=targets.get(metric);
      if (!reference) continue;
      // The ledger rounds percentages to nine decimals. Remove that noise
      // before rounding a fractional question up to a whole hit.
      const target=metric.startsWith("ndcg") ? reference.goal/100
        : Math.ceil(+(reference.goal*n/100).toFixed(8));
      rows.push({index,metric,measured,target,reference:reference.names.join(", ")});
    }
  }
  return rows;
}

function compareOrders(index,control,orders,replay,pool=false) {
  const baseline=load("wide-"+index);
  assert.deepEqual(control.map(r=>r.id),baseline.map(r=>r.id));
  assert.deepEqual(orders.map(r=>r.id),baseline.map(r=>r.id));
  const rows=baseline.map((r,i)=>({...r,order:orders[i].order}));
  if (replay) {
    assert.equal(replay.length,rows.length);
    for (const [i,row] of rows.entries()) assert.deepEqual(replay[i],row,row.id);
  }
  const {cases}=checkedCases(index,rows,pool);
  let changed=0;
  for (const [i,{wide,order}] of rows.entries()) {
    const before=control[i].order;
    if (order.some((pos,j)=>pos!==before[j])) changed++;
    cases[i].previous=before.map(j=>wide[j]);
  }
  return {changed,scores:scoreCases(index,cases,[true],[5,10,20,40])};
}

// The warm timing sample alternates execution order. Check both readers
// against their full replays before removing the two model warmups.
export function openingTimes(rows) {
  const {n,median,wideMedian,p95,wideP95}=checkTimings(rows,"wide","openings");
  return {n,median,openingMedian:wideMedian,p95,openingP95:wideP95};
}

export function similarityTimes(rows) {
  const {n,median,wideMedian,p95,wideP95}=checkTimings(rows,"openings","similarity");
  return {n,median,similarityMedian:wideMedian,p95,similarityP95:wideP95};
}

export function poolTimes(rows) {
  const {n,median,wideMedian,p95,wideP95}=checkTimings(rows,"similarity","pool");
  return {n,median,poolMedian:wideMedian,p95,poolP95:wideP95};
}

function checkTimings(rows,control,updated) {
  const passages=keyed(load("wide-expanded"));
  const before=keyed(load(control+"-expanded"));
  const after=keyed(load(updated+"-expanded"));
  assert.equal(rows.length,34);
  assert.equal(keyed(rows).size,34);
  for (const [i,{n,id,hits,ms}] of rows.entries()) {
    assert.equal(n,i);
    const {wide}=passages.get(id);
    const {order}=before.get(id);
    assert.deepEqual(hits,[order,after.get(id).order].map(o=>o.slice(0,5).map(j=>wide[j])));
    assert.ok(ms.length===2 && ms.every(x=>Number.isFinite(x) && x>0));
  }
  return times(rows.slice(2));
}

function times(pairs) {
  const at=(column,q)=>{
    const ms=pairs.map(row=>row.ms[column]).sort((a,b)=>a-b);
    return +ms[Math.ceil(q*ms.length)-1].toFixed(2);
  };
  return {n:pairs.length,median:at(0,.5),wideMedian:at(1,.5),p95:at(0,.95),wideP95:at(1,.95)};
}

export function scaleTimes(rows) {
  assert.equal(rows.length,78);
  return ["track","topic","ceramic"].map(key=>{
    const group=rows.filter(row=>row.key===key);
    assert.equal(group.length,26);
    for (const [i,r] of group.entries()) {
      assert.equal(r.i,i);
      assert.deepEqual(r.hits,[20,20]);
      assert.ok(r.ms.length===2 && r.ms.every(x=>Number.isFinite(x) && x>0));
    }
    return {key,...times(group.slice(2))};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  console.table(scaleTimes(load("wide-scale")));
  console.table([openingTimes(load("openings-times"))]);
  console.table([similarityTimes(load("similarity-times"))]);
  console.table([poolTimes(load("pool-times"))]);
  const files=process.argv.slice(2);
  assert.ok(files.length===0 || files.length===2,"Supply opening and expanded replays together");
  for (const [i,index] of ["opening","expanded"].entries()) {
    const rows=load("wide-"+index);
    const replay=files.length ? readFileSync(files[i],"utf8").trim().split("\n").map(JSON.parse) : null;

    const {scores,reads,ceiling}=compareWide(index,rows);
    console.log({index,reads,ceiling});
    console.table(scores.filter(r=>r.group==="overall" || (r.unit==="session" && r.k===20))
      .map(r=>r.k===20 && r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
    for (const [name,update] of [
      ["openings",compareOpenings(index,load("openings-"+index))],
      ["similarity",compareSimilarity(index,load("similarity-"+index))],
      ["pool",comparePool(index,load("pool-"+index))],
      ["actions",compareActions(index,load("actions-"+index))],
      ["counts",compareCounts(index,load("counts-"+index),replay)],
    ]) {
      console.log({index,name,changedOrders:update.changed});
      if (name==="counts") console.table(sessionTargets(update.scores));
      console.table(update.scores.filter(r=>r.group==="overall" || r.unit==="session")
        .map(r=>r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
    }
  }
}
