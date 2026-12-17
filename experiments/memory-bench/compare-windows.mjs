// Each result covers one distinct conversation. A window can match several
// evidence messages but only counts once in the precision numerator.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { applyOrders } from "./compare-adjacent.mjs";
import { contextualOrder } from "./compare-contextual.mjs";
import { goals,load } from "./score.mjs";

export function windowMetrics({hits,gold},radius,k) {
  let matches=0,covered=0,turns=0;
  for (const [id,anchor,size] of hits.slice(0,k)) {
    const start=Math.max(0,anchor-radius),end=Math.min(size,anchor+radius+1);
    turns+=end-start;
    const count=gold?.filter(([i,j])=>id===i && start<=j && j<end).length ?? 0;
    if (count) matches++;
    covered+=count;
  }
  return {hit:Number(matches>0),recall:gold?covered/gold.length:0,precision:matches/k,turns};
}

function validate(rows) {
  const counts=[199,105,193,260,242,158,190,239,196,204];
  assert.equal(rows.length,1986);
  const prior=applyOrders(load("locomo"),load("adjacent-locomo"));
  const orders=load("balanced-locomo");
  const controls=new Map(prior.map(({index,q,wide,order,gold},n)=>{
    const [i,j,positions]=orders[n];
    assert.deepEqual([index,q],[i,j]);
    return [index+"/"+q,{top:contextualOrder(order,positions).slice(0,5).map(k=>wide[k]),gold}];
  }));
  let n=0,unknown=0;
  for (const [index,count] of counts.entries()) {
    const sizes=new Map();
    for (let q=0;q<count;q++) {
      const row=rows[n++];
      assert.deepEqual([row.index,row.q],[index,q]);
      const {hits,gold}=row;
      assert.equal(hits.length,5);
      assert.equal(new Set(hits.map(r=>r[0])).size,5);
      for (const hit of hits) {
        const [id,anchor,size]=hit;
        assert.ok(hit.length===3 && hit.every(Number.isSafeInteger) && id>0 && anchor>=0 && anchor<size);
        if (sizes.has(id)) assert.equal(size,sizes.get(id));
        sizes.set(id,size);
      }
      const key=index+"/"+q;
      const control=controls.get(key);
      if (control) {
        assert.deepEqual(hits.map(([id])=>id),control.top);
        controls.delete(key);
      }
      if (gold===null) { unknown++; continue; }
      assert.ok(gold.length && new Set(gold.map(String)).size===gold.length);
      assert.deepEqual([...new Set(gold.map(([id])=>id))],control.gold);
    }
    for (const row of rows.slice(n-count,n)) for (const ref of row.gold ?? []) {
      const [id,j]=ref;
      assert.ok(ref.length===2 && ref.every(Number.isSafeInteger) && j>=0 && j<sizes.get(id));
    }
  }
  assert.equal(controls.size,0);
  assert.equal(unknown,13);
}

export function scoreWindows(rows=load("windows")) {
  validate(rows);
  const targets=goals().filter(g=>g.group==="LoCoMo D-ACR");
  const result=[];
  for (const group of ["full","resolved","first six","last four"]) {
    const part=rows.filter(row=>group==="full" || (group==="resolved" ? row.gold : (group==="first six")===(row.index<6)));
    for (const radius of [0,1,2,3,6,12]) for (const k of [1,3,5]) {
      const scored=part.map(row=>windowMetrics(row,radius,k));
      const total=key=>scored.reduce((sum,r)=>sum+r[key],0);
      const metrics={};
      for (const key of ["hit","recall","precision"]) {
        metrics[key]=+(100*total(key)/part.length).toFixed(2);
        if (group==="full") metrics[key+"Target"]=targets.find(t=>t.metric===key+k).goal;
      }
      result.push({group,n:part.length,radius,k,hits:total("hit"),...metrics,turns:+(total("turns")/part.length).toFixed(2)});
    }
  }
  return result;
}

// Even a perfect one-result-per-conversation ranking cannot have more
// relevant results than distinct conversations containing gold messages.
export function windowBounds(rows=load("windows")) {
  validate(rows);
  return [1,3,5].map(k=>{
    let relevant=0,reachable=0;
    for (const {gold,hits} of rows) {
      const sessions=new Set(gold?.map(([id])=>id));
      relevant+=Math.min(k,sessions.size);
      if (hits.slice(0,k).some(([id])=>sessions.has(id))) reachable++;
    }
    return {k,precisionCeiling:+(100*relevant/(k*rows.length)).toFixed(2),
      currentSessionsHitCeiling:+(100*reachable/rows.length).toFixed(2)};
  });
}

export function windowTimes(sample=load("window-times")) {
  const rows=load("windows");
  assert.equal(sample.length,Math.ceil(rows.length/9));
  for (const [i,{index,q,position,ms,bytes,turns,calls}] of sample.entries()) {
    const row=rows[i*9];
    assert.deepEqual([index,q,position],[row.index,row.q,i*9]);
    assert.deepEqual(calls,[1,1,1,6]);
    for (const values of [ms,bytes,turns]) assert.ok(values.length===4 && values.every(x=>Number.isFinite(x) && x>0));
    assert.ok([...bytes,...turns].every(Number.isSafeInteger));
    assert.ok(turns[0]===5 && turns[1]===turns[3] && turns[1]<=25 && turns[1]<=turns[2] && turns[2]<=125);
  }
  const warm=sample.slice(4);
  return ["anchor","two","twelve","five reads"].map((mode,i)=>{
    const times=warm.map(r=>r.ms[i]).sort((a,b)=>a-b);
    const percentile=q=>+times[Math.ceil(q*times.length)-1].toFixed(2);
    const mean=name=>+(warm.reduce((sum,row)=>sum+row[name][i],0)/warm.length).toFixed(2);
    return {mode,n:warm.length,calls:warm[0].calls[i],median:percentile(.5),p95:percentile(.95),
      bytes:mean("bytes"),turns:mean("turns")};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const rows=load("windows");
  if (process.argv[2]) assert.deepEqual(readFileSync(process.argv[2],"utf8").trim().split("\n").map(JSON.parse),rows);
  console.table(scoreWindows(rows));
  console.table(windowBounds(rows));
  const sample=process.argv[3] ? readFileSync(process.argv[3],"utf8").trim().split("\n").map(JSON.parse) : undefined;
  console.table(windowTimes(sample));
}
