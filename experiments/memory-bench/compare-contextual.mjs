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

export function conversationRows(locomo) {
  const prior=applyOrders(load("locomo"),load("adjacent-locomo"));
  assert.equal(locomo.length,prior.length);
  return prior.map((row,i)=>{
    const [index,q,positions]=locomo[i];
    assert.deepEqual([index,q],[row.index,row.q]);
    return {...row,order:contextualOrder(row.order,positions)};
  });
}

export function scoreContextual(locomo=load("contextual-locomo"),expanded=load("contextual-expanded"),
  opening=load("contextual-opening"),replays=[],againstContextual=false) {
  return compareViews(locomo,expanded,opening,replays,againstContextual?"contextual":null);
}

function compareViews(locomo,expanded,opening,replays,controlName) {
  assert.ok(!replays.length || replays.length===3);
  const prior=controlName ? conversationRows(load(controlName+"-locomo"))
    : applyOrders(load("locomo"),load("adjacent-locomo"));
  const current=conversationRows(locomo);
  if (replays.length) assert.deepEqual(current,replays[0]);
  const users=new Map(load("users").map(r=>[r.id,r]));
  const transfer=[expanded,opening].flatMap((updates,j)=>{
    const index=j===0?"expanded":"opening";
    const wideRows=load("wide-"+index);
    const baseline=applyOrders(load("blend-"+index),load("adjacent-"+index));
    const control=controlName ? load(controlName+"-"+index) : null;
    assert.equal(updates.length,470);
    if (control) assert.equal(control.length,updates.length);
    if (replays.length) assert.equal(replays[j+1].length,470);
    const cases=baseline.map(({id,mixed,order:earlier},i)=>{
      assert.equal(id,updates[i][0]);
      assert.equal(id,wideRows[i].id);
      const {wide}=wideRows[i];
      const {split,gold,supporting}=users.get(id);
      const order=contextualOrder(mixed,updates[i][1]);
      if (replays.length) assert.deepEqual(replays[j+1][i],{id,wide,mixed,order});
      if (control) {
        assert.equal(control[i][0],id);
        earlier=contextualOrder(mixed,control[i][1]);
      }
      const ranked=order.map(k=>wide[k]);
      return {gold,split,supporting,standard:mixed.map(k=>wide[k]),wide:ranked,
        previous:earlier.map(k=>wide[k]),ranked};
    });
    // The rerank field indicates which control the new reader is compared with.
    return scoreCases(index,cases,control?[true]:[false,true],[1,5,10],[1,5,10]);
  });
  const labels=controlName==="balanced" ? ["balanced","combined"] : controlName ? ["original","balanced"] : ["plain","contextual"];
  return {locomo:pairedLocomo(current,prior,...labels),transfer};
}

export function scoreBalanced(replays=[]) {
  return compareViews(load("balanced-locomo"),load("balanced-expanded"),load("balanced-opening"),replays,"contextual");
}

export function scoreCombined(replays=[]) {
  return compareViews(load("combined-locomo"),load("combined-expanded"),load("combined-opening"),replays,"balanced");
}

// For limit one the control and shortcut must agree. Check every winner
// against a full replay before measuring time, even during warmup.
export function leaderTimes(samples=load("combined-times")) {
  const prior=conversationRows(load("balanced-locomo"));
  const combined=conversationRows(load("combined-locomo"));
  assert.equal(samples.length,Math.ceil(prior.length/9));
  const cases=samples.map(({index,q,ids,ms,calls},i)=>{
    const row=prior[i*9],other=combined[i*9];
    assert.deepEqual([index,q],[row.index,row.q]);
    const leader=row.wide[row.order[0]];
    assert.deepEqual(ids,[leader,leader,other.wide[other.order[0]]]);
    assert.ok(ms.length===3 && ms.every(t=>Number.isFinite(t) && t>0));
    assert.ok(calls.length===3 && calls[0]===1 && [0,1].includes(calls[1]) && [0,1,2].includes(calls[2]));
    return {ms,calls,hits:ids.map(id=>row.gold.includes(id))};
  }).slice(4);
  return ["previous","shortcut","combined"].map((mode,i)=>{
    const times=cases.map(c=>c.ms[i]).sort((a,b)=>a-b);
    const percentile=q=>+times[Math.ceil(q*times.length)-1].toFixed(2);
    const hits=cases.filter(c=>c.hits[i]);
    const passes=n=>cases.filter(c=>c.calls[i]===n).length;
    return {mode,n:cases.length,median:percentile(0.5),p95:percentile(0.95),p99:percentile(0.99),
      zero:passes(0),one:passes(1),two:passes(2),hits:hits.length,
      within50:hits.filter(c=>c.ms[i]<=50).length,within100:hits.filter(c=>c.ms[i]<=100).length,
      faster:cases.filter(c=>c.ms[i]<c.ms[0]).length,twice:cases.filter(c=>2*c.ms[i]<=c.ms[0]).length};
  });
}

// The timing pass must return the same rankings as the accuracy pass.
export function timedHits(pairs=load("contextual-pairs"),balanced=false) {
  const original=conversationRows(load("contextual-locomo"));
  const prior=balanced ? original : applyOrders(load("locomo"),load("adjacent-locomo"));
  const current=balanced ? conversationRows(load("balanced-locomo")) : original;
  assert.equal(pairs.length,Math.ceil(prior.length/9));
  const cases=pairs.map(({index,q,ids,ms},i)=>{
    const row=prior[i*9];
    assert.deepEqual([index,q],[row.index,row.q]);
    assert.ok(ms.length===2 && ms.every(t=>Number.isFinite(t) && t>0));
    const top=rank=>rank.slice(0,10).map(j=>row.wide[j]);
    assert.deepEqual(ids,[top(row.order),top(current[i*9].order)]);
    return {ms,hits:ids.map(list=>row.gold.includes(list[0]))};
  }).slice(4);
  const modes=balanced ? ["original","balanced"] : ["plain","contextual"];
  return modes.map((mode,i)=>{
    const times=cases.map(c=>c.ms[i]).sort((a,b)=>a-b);
    const percentile=q=>+times[Math.ceil(q*times.length)-1].toFixed(2);
    const hits=cases.filter(c=>c.hits[i]);
    return {mode,n:cases.length,median:percentile(0.5),p95:percentile(0.95),p99:percentile(0.99),
      faster:cases.filter(c=>c.ms[i]<c.ms[1-i]).length,
      hits:hits.length,within50:hits.filter(c=>c.ms[i]<=50).length,within100:hits.filter(c=>c.ms[i]<=100).length};
  });
}

export function contextualTimes(rows) {
  return adjacentTimes(rows).map(({adjacentMedian,adjacentP95,...rest})=>
    ({...rest,contextualMedian:adjacentMedian,contextualP95:adjacentP95}));
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const balanced=process.argv[2]==="--balanced";
  const combined=process.argv[2]==="--combined";
  const files=process.argv.slice(balanced||combined?3:2);
  assert.ok([0,3].includes(files.length) || (balanced && files.length===5) || (combined && files.length===4),
    "Supply three ranking replays and optionally two timing files for --balanced or one for --combined");
  const read=p=>readFileSync(p,"utf8").trim().split("\n").map(JSON.parse);
  const replays=files.slice(0,3).map(read);
  const {locomo,transfer}=combined ? scoreCombined(replays) : balanced ? scoreBalanced(replays) : scoreContextual(undefined,undefined,undefined,replays);
  console.table(locomo);
  console.table(transfer.filter(r=>r.group==="overall"));
  if (combined) {
    console.table(leaderTimes(files.length===4 ? read(files[3]) : undefined));
  } else if (balanced) {
    console.table([0,3].flatMap((workers,i)=>{
      const pairs=files.length===5 ? read(files[3+i]) : load("balanced-pairs-"+workers);
      return timedHits(pairs,true).map(row=>({workers,...row}));
    }));
  } else {
    console.table(contextualTimes(load("contextual-times")));
    console.table(timedHits());
  }
}
