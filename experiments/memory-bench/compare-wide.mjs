import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { interval } from "./compare-indexing.mjs";
import { load, metrics } from "./score.mjs";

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

export function compareWide(index,rows) {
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
    assert.ok(order.slice(0,10).every(i=>i<20));
    assert.ok(order.slice(0,40).every(i=>i<40));
    assert.ok(order.slice(40).every((i,j)=>i===j+40));
    // The reranker must retain the original first hit, even if irrelevant.
    const slots=new Set([wide[0][0],...gold]).size;
    if (slots<=5 && gold.every(s=>positions.get(s)<20)) ceiling++;
    reads+=standard.length+wide.length*2;
    return {split,gold,supporting,standard,wide,previous:current.map(i=>standard[i]),ranked:order.map(i=>wide[i])};
  });
  const scores=[];
  for (const unit of ["session","message"]) for (const rerank of [false,true]) {
    // The previous single-citation reranker has a pinned top ten only.
    for (const k of rerank ? [5,10] : [5,10,20,40,50,80]) {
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
  return {scores,reads,ceiling};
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
    const pairs=group.slice(2);
    const at=(column,q)=>{
      const ms=pairs.map(row=>row.ms[column]).sort((a,b)=>a-b);
      return +ms[Math.ceil(q*ms.length)-1].toFixed(2);
    };
    return {key,n:pairs.length,median:at(0,.5),wideMedian:at(1,.5),p95:at(0,.95),wideP95:at(1,.95)};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  console.table(scaleTimes(load("wide-scale")));
  const files=process.argv.slice(2);
  assert.ok(files.length===0 || files.length===2,"Supply opening and expanded replays together");
  for (const [i,index] of ["opening","expanded"].entries()) {
    const rows=load("wide-"+index);
    if (files.length) {
      const replay=readFileSync(files[i],"utf8").trim().split("\n").map(JSON.parse);
      assert.deepEqual(replay,rows);
    }
    const {scores,reads,ceiling}=compareWide(index,rows);
    console.log({index,reads,ceiling});
    console.table(scores.filter(r=>r.group==="overall" || (r.unit==="session" && r.k===20))
      .map(r=>r.k===20 && r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
  }
}
