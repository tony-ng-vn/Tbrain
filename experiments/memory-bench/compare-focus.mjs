import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { applyOrders } from "./compare-adjacent.mjs";
import { contextualOrder } from "./compare-contextual.mjs";
import { load } from "./score.mjs";

const percent=x=>+(100*x).toFixed(2);
const sum=values=>values.reduce((s,x)=>s+x,0);

export function distinctBounds(rows=load("windows")) {
  return [1,3,5].map(k=>percent(sum(rows.map(r=>Math.min(k,new Set(r.gold?.map(String)).size)))/(k*rows.length)));
}

// Match the exact number of returned turns, including at episode boundaries.
// Prefer the earlier message when two neighbors are equally distant.
export function nearest(positions,budget) {
  return positions.toSorted((a,b)=>Math.abs(a)-Math.abs(b) || a-b).slice(0,budget);
}

function checkSelection(positions,selected,budget) {
  assert.equal(selected.length,Math.min(positions.length,budget));
  assert.equal(selected.length,new Set(selected).size);
  assert.ok(selected.every(p=>positions.includes(p)));
}

function outcomes(gold,hits,k,budget) {
  const refs=new Set(gold?.map(String));
  const matched=[0,0,0],scores=[0,0,0],truncated=[0,0,0],sizes=[0,0,0];
  for (const {id,positions,selected,ordinal,cut} of hits.slice(0,k)) {
    const groups=[nearest(positions,budget),selected.slice(0,budget),positions];
    for (const [i,group] of groups.entries()) {
      const start=scores[i];
      for (const p of [0,...group]) {
        sizes[i]++;
        if (refs.has(String([id,ordinal(p)]))) {
          scores[i]++;
          truncated[i]+=Number(cut(p));
        }
      }
      if (scores[i]>start) matched[i]++;
    }
  }
  return scores.map((value,i)=>({any:Number(value>0),all:Number(value>0 && value===refs.size),
    recall:refs.size?value/refs.size:0,precision:matched[i]/k,turns:sizes[i],truncated:truncated[i]}));
}

function summarize(cases,splits,budgets) {
  const results=[];
  for (const budget of budgets) for (const k of [1,3,5]) {
    const scores=cases.map(({gold,hits,split})=>({split,arms:outcomes(gold,hits,k,budget)}));
    for (const group of ["overall",...splits]) {
      const part=scores.filter(r=>group==="overall" || group===r.split);
      const n=part.length;
      const total=(arm,key)=>sum(part.map(r=>r.arms[arm][key]));
      const totals=key=>[0,1,2].map(i=>total(i,key));
      const count=(i,j,key)=>part.filter(r=>r.arms[i][key]>r.arms[j][key]).length;
      results.push({group,budget,k,n,any:totals("any"),gains:count(1,0,"any"),losses:count(0,1,"any"),
        all:totals("all"),completeGains:count(1,0,"all"),completeLosses:count(0,1,"all"),
        recall:totals("recall").map(x=>percent(x/n)),turns:totals("turns").map(x=>+(x/n).toFixed(2)),
        precision:totals("precision").map(x=>percent(x/n)),truncated:totals("truncated")});
    }
  }
  return results;
}

export function compareFocus(rows=load("focus-locomo")) {
  const original=load("windows");
  assert.equal(rows.length,original.length);
  const cases=rows.map(({index,q,hits},i)=>{
    const prior=original[i];
    assert.deepEqual([index,q,hits.length],[prior.index,prior.q,5]);
    return {split:index<6?"first six":"last four",gold:prior.gold,hits:hits.map(([id,j,selected],rank)=>{
      const [session,anchor,length]=prior.hits[rank];
      assert.deepEqual([id,j],[session,anchor]);
      const positions=[];
      for (let p=-12;p<=12;p++) if (p && j+p>=0 && j+p<length) positions.push(p);
      checkSelection(positions,selected,12);
      return {id,positions,selected,ordinal:p=>j+p,cut:()=>false};
    })};
  });
  return summarize(cases,["first six","last four"],[2,4,12]);
}

export function transferFocus(rows=load("focus-expanded")) {
  const users=load("users"),wide=load("wide-expanded"),orders=load("balanced-expanded");
  const prior=applyOrders(load("blend-expanded"),load("adjacent-expanded"));
  assert.equal(rows.length,470);
  const cases=rows.map(({id,hits},i)=>{
    const {split,supporting}=users[i];
    for (const key of [users[i].id,wide[i].id,orders[i][0],prior[i].id]) assert.equal(id,key);
    const order=contextualOrder(prior[i].mixed,orders[i][1]);
    assert.equal(hits.length,Math.min(5,order.length));
    return {split,gold:supporting,hits:hits.map(([session,j,ordinals,selected,truncated],rank)=>{
      assert.ok(Number.isInteger(j) && j>=0 && j<ordinals.length && j<=12 && ordinals.length-j<=13);
      assert.deepEqual([session,ordinals[j]],wide[i].wide[order[rank]]);
      assert.ok(ordinals.every((x,n)=>Number.isSafeInteger(x) && x>=0 && (!n || x>ordinals[n-1])));
      const positions=ordinals.map((_,n)=>n-j).filter(Boolean);
      checkSelection(positions,selected,4);
      assert.ok(truncated.every(n=>Number.isInteger(n) && n>=0 && n<ordinals.length));
      return {id:session,positions,selected,ordinal:p=>ordinals[j+p],cut:p=>truncated.includes(j+p)};
    })};
  });
  return summarize(cases,["dev","reserved"],[4]);
}

export function focusTimes(rows=load("focus-times")) {
  const prior=load("window-times");
  assert.equal(rows.length,prior.length);
  for (const [i,{index,q,position,ms,calls,bytes,turns}] of rows.entries()) {
    const original=prior[i];
    assert.deepEqual([index,q,position],[original.index,original.q,i*9]);
    assert.deepEqual(calls,[1,1,1,1]);
    for (const values of [ms,bytes,turns]) assert.ok(values.length===4 && values.every(x=>Number.isFinite(x) && x>0));
    assert.ok([...bytes,...turns].every(Number.isSafeInteger));
    assert.ok(turns[0]<=turns[1] && turns[1]<=15 && turns[1]<=turns[2] && turns[2]<=25);
    assert.ok(turns[2]<=turns[3] && turns[3]===original.turns[2]);
  }
  const warm=rows.slice(4);
  return ["context 1","focus 2","focus 4","context 12"].map((mode,i)=>{
    const times=warm.map(r=>r.ms[i]).sort((a,b)=>a-b);
    const percentile=q=>+times[Math.ceil(q*times.length)-1].toFixed(2);
    const mean=key=>+(sum(warm.map(r=>r[key][i]))/warm.length).toFixed(2);
    return {mode,n:warm.length,median:percentile(.5),p95:percentile(.95),bytes:mean("bytes"),turns:mean("turns")};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(files.length===0 || files.length===3);
  const read=path=>readFileSync(path,"utf8").trim().split("\n").map(JSON.parse);
  if (files.length) {
    assert.deepEqual(read(files[0]),load("focus-locomo"));
    assert.deepEqual(read(files[1]),load("focus-expanded"));
  }
  console.log("Distinct evidence precision ceilings at 1, 3 and 5",distinctBounds());
  console.log("Columns in triples show nearest, focused and full context.");
  for (const r of [...compareFocus(),...transferFocus()]) console.log(JSON.stringify(r));
  console.table(focusTimes(files.length?read(files[2]):undefined));
}
