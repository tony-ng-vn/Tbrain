import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load } from "./score.mjs";
import { probeSummary, tokens } from "./probe-bench.mjs";

const sizes=[199,105,193,260,242,158,190,239,196,204];
const extra=new Map([["0:30",3],["0:37",1],["0:46",3],["8:31",3],["8:38",3],["8:46",3],["9:39",3],["9:42",3]]);

function validate(rows,depth) {
  assert.ok(depth===10 || depth===20);
  const positions=Array.from({length:depth},(_,i)=>i);
  const control=load("locomo");
  let cursor=0,prior=0;
  for (const [index,size] of sizes.entries()) for (let q=0;q<size;q++) {
    const row=rows[cursor++];
    const category=extra.get(index+":"+q);
    const ref=category ? {index,q,category} : control[prior++];
    assert.deepEqual([row.index,row.q,row.category],[ref.index,ref.q,ref.category]);
    const {chars,matches,required}=row;
    assert.ok(Number.isInteger(required) && required>=matches.length);
    if (row.category===5) assert.equal(required,0);
    assert.ok(chars.length===depth && chars.every(x=>Number.isInteger(x) && x>0));
    assert.deepEqual(matches,positions.filter(i=>matches.includes(i)));
    for (const [count,order] of [row.old,row.current]) {
      assert.ok(Number.isInteger(count) && count>=1 && count<=10);
      assert.deepEqual(order.toSorted((a,b)=>a-b),positions);
    }
  }
  assert.equal(cursor,rows.length);
  assert.equal(prior,control.length);
}

function page(row,key,limit) {
  const [count,order]=row[key];
  const ids=order.slice(0,limit??count);
  const hits=ids.filter(i=>row.matches.includes(i)).length;
  const chars=ids.reduce((n,i)=>n+row.chars[i],ids.length-1);
  return {any:hits>0,all:row.required>0 && hits===row.required,tokens:tokens(chars)};
}

export function namedSummary(rows=load("named"),groups=[
  ["first six",r=>r.index<6],["last four",r=>r.index>=6],
],depth=10,previous=null) {
  validate(rows,depth);
  // The wide reader can draw its second batch from a different pool.
  // Resolve labels and lengths against the corresponding reader's rows.
  if (previous) {
    validate(previous,depth);
    rows=rows.map((r,i)=>{
      const old=previous[i];
      assert.deepEqual([r.index,r.q,r.required],[old.index,old.q,old.required]);
      return {...r,previousRow:old};
    });
  }
  const results=[];
  const categories=[1,2,3,4].map(category=>[category,r=>r.category===category]);
  for (const [group,include] of [["all",()=>true],...groups,...categories]) {
    const part=rows.filter(include);
    const n=part.filter(r=>r.category!==5).length;
    for (const limit of depth===20?[1,2,5,null,10,20]:[1,2,5,null,10]) {
      const metric=limit===1?"any":"all";
      const stats={group,limit:limit??"page",n,before:0,after:0,gains:0,losses:0};
      const costs=[[],[]];
      for (const r of part) {
        const a=previous?page(r.previousRow,"current",limit):page(r,"old",limit);
        const b=page(r,"current",limit);
        costs[0].push(a.tokens);
        costs[1].push(b.tokens);
        if (r.category===5) continue;
        stats.before+=Number(a[metric]);
        stats.after+=Number(b[metric]);
        stats.gains+=Number(!a[metric] && b[metric]);
        stats.losses+=Number(a[metric] && !b[metric]);
      }
      for (const [i,values] of costs.entries()) {
        values.sort((a,b)=>a-b);
        const mid=values.length/2;
        const suffix=i?"After":"Before";
        stats["median"+suffix]=Math.floor((values[Math.floor(mid)]+values[Math.ceil(mid)-1])/2);
        stats["mean"+suffix]=Math.round(values.reduce((x,y)=>x+y,0)/values.length);
      }
      results.push(stats);
    }
  }
  return results;
}

// The probe replay uses the same timestamped passages but supplies its own
// question order. Check both readers against independent calls on that set.
export function namedProbes(rows=load("named"),replay=load("named-probes"),old=load("probe-results")) {
  for (const [i,r] of replay.entries()) {
    assert.equal(r.q,old[i].q);
    const row=rows[r.q];
    assert.deepEqual([row.index,row.q],[0,r.q]);
    for (const mode of ["passages","blend","deep"]) {
      assert.deepEqual(r[mode].ids,old[i][mode].ids);
    }
    for (const [key,record] of [["old",old[i]],["current",r]]) {
      const [count,order]=row[key];
      const ids=record.passages.ids.concat(row.additionalIds??[]);
      assert.equal(new Set(ids).size,order.length);
      assert.deepEqual(record.brief.ids,order.slice(0,count).map(j=>ids[j]));
    }
  }
  return probeSummary(replay);
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2).map(f=>readFileSync(f,"utf8").trim().split("\n").map(JSON.parse));
  console.table(namedSummary(files[0]));
  console.table(namedProbes(...files));
}
