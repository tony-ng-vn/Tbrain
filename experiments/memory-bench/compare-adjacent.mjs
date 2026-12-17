// Store only changed permutations. The original wide citations, question
// positions and labels are immutable, including during a live replay.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load } from "./score.mjs";
import { compareLocomo } from "./compare-blend.mjs";
import { compareBlend } from "./compare-wide.mjs";

export function applyOrders(rows,changes) {
  const key=r=>r.id ?? r.index+"/"+r.q;
  const updates=new Map(changes.map(r=>[key(r),r]));
  assert.equal(updates.size,changes.length,"Duplicate question");
  const result=rows.map(row=>{
    const patch=updates.get(key(row));
    if (!patch) return row;
    updates.delete(key(row));
    const {order,mixed}=patch;
    const replacement=row.id===undefined ? {index:row.index,q:row.q,order} : {id:row.id,order,mixed};
    assert.deepEqual(patch,replacement);
    for (const field of row.mixed ? ["mixed","order"] : ["order"]) {
      assert.deepEqual([...patch[field]].sort((a,b)=>a-b),row[field].map((_,i)=>i));
    }
    const updated={...row,...replacement};
    assert.notDeepEqual(updated,row);
    return updated;
  });
  assert.equal(updates.size,0,"Unknown question");
  return result;
}

export function adjacentTimes(rows) {
  assert.equal(rows.length,96);
  return ["case","topic","ceramic"].map(key=>{
    const pairs=rows.filter(r=>r.key===key);
    assert.equal(pairs.length,32);
    for (const [j,{round,i,ms,hits}] of pairs.entries()) {
      assert.deepEqual([round,i],[Math.floor(j/16),j%16]);
      assert.deepEqual(hits,[20,20]);
      assert.ok(ms.length===2 && ms.every(n=>Number.isFinite(n) && n>0));
    }
    const sample=pairs.filter(r=>r.i>=2);
    const percentile=(column,q)=>{
      const ms=sample.map(r=>r.ms[column]).sort((a,b)=>a-b);
      return +ms[Math.ceil(ms.length*q)-1].toFixed(2);
    };
    return {key,n:sample.length,median:percentile(0,.5),adjacentMedian:percentile(1,.5),
      p95:percentile(0,.95),adjacentP95:percentile(1,.95),faster:sample.filter(r=>r.ms[1]<r.ms[0]).length};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(!files.length || files.length===3,"Supply LoCoMo, opening and expanded replays together");
  const read=i=>files.length ? readFileSync(files[i],"utf8").trim().split("\n").map(JSON.parse) : null;
  const rows=applyOrders(load("locomo"),load("adjacent-locomo"));
  if (files.length) assert.deepEqual(read(0),rows);
  console.table(compareLocomo(rows,true));
  console.table(adjacentTimes(load("adjacent-times")));
  for (const [i,index] of ["opening","expanded"].entries()) {
    const orders=applyOrders(load("blend-"+index),load("adjacent-"+index));
    const scores=compareBlend(index,orders,read(i+1),true);
    console.table(scores.filter(r=>r.group==="overall" || (r.unit==="session" && r.k<=10)));
  }
}
