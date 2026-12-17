import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load, goals } from "./score.mjs";
import { compareBlend } from "./compare-wide.mjs";

const labels=["hit1","recall3","recall5","mrr","ndcg5"];
const sum=values=>values.reduce((a,b)=>a+b,0);
const percent=x=>+(100*x).toFixed(2);

// LoCoMo uses fractional session recall and log2(rank+1). LongMemEval
// uses complete or any hits and discounts the first two positions equally.
export function locomoMetrics(gold,ranked) {
  assert.ok(gold.length>0 && new Set(gold).size===gold.length);
  assert.equal(new Set(ranked).size,ranked.length);
  const hits=ranked.map(s=>Number(gold.includes(s)));
  const recall=k=>sum(hits.slice(0,k))/gold.length;
  const dcg=a=>sum(a.slice(0,5).map((v,i)=>v/Math.log2(i+2)));
  const first=hits.indexOf(1);
  return [Number(first===0),recall(3),recall(5),first<0?0:1/(first+1),dcg(hits)/dcg(gold.map(()=>1))];
}

// Resample whole conversations because questions in a history share evidence.
export function interval(groups) {
  let seed=917;
  const draw=()=>Math.floor(((seed=(1664525*seed+1013904223)>>>0)/4294967296)*groups.length);
  const diffs=Array.from({length:4000},()=>{
    let delta=0,n=0;
    for (let i=0;i<groups.length;i++) {
      const group=groups[draw()];
      delta+=group.delta;
      n+=group.n;
    }
    return delta/n;
  }).sort((a,b)=>a-b);
  return [percent(diffs[99]),percent(diffs[3899])];
}

export function compareLocomo(rows,againstBlend=false) {
  return pairedLocomo(rows,againstBlend?load("locomo"):null,againstBlend?"blend":"wide",againstBlend?"adjacent":"blend");
}

export function pairedLocomo(rows,previous,beforeLabel,afterLabel) {
  assert.equal(rows.length,1978);
  assert.equal(new Set(rows.map(r=>r.index+"/"+r.q)).size,rows.length);
  assert.deepEqual([1,2,3,4,5].map(c=>rows.filter(r=>r.category===c).length),[281,321,89,841,446]);
  const cases=rows.map(({index,q,gold,wide,order,category},i)=>{
    assert.ok(Number.isSafeInteger(index) && index>=0 && index<10 && Number.isSafeInteger(q) && q>=0);
    assert.ok([...gold,...wide].every(i=>Number.isSafeInteger(i)&&i>0));
    assert.deepEqual([...order].sort((a,b)=>a-b),wide.map((_,i)=>i));
    if (previous) {
      assert.deepEqual({...previous[i],order},{index,q,gold,wide,category,order});
    }
    const before=previous ? previous[i].order.map(j=>wide[j]) : wide;
    return {index,b:locomoMetrics(gold,before),a:locomoMetrics(gold,order.map(i=>wide[i]))};
  });
  const targets=goals().filter(g=>g.group==="LoCoMo retrieval");
  const scores=[];
  for (const group of ["overall","first six","last four"]) {
    const part=cases.filter(r=>group==="overall" || (r.index<6)===(group==="first six"));
    for (const [j,metric] of labels.entries()) {
      const clusters=[...new Set(part.map(r=>r.index))].map(index=>{
        const records=part.filter(r=>r.index===index);
        return {n:records.length,delta:sum(records.map(r=>r.a[j]-r.b[j]))};
      });
      const mean=side=>percent(sum(part.map(r=>r[side][j]))/part.length);
      const ref=targets.find(t=>t.metric===metric);
      scores.push({group,metric,n:part.length,[beforeLabel]:mean("b"),[afterLabel]:mean("a"),
        gains:part.filter(r=>r.a[j]>r.b[j]).length,losses:part.filter(r=>r.a[j]<r.b[j]).length,
        paired95:interval(clusters).join(" to "),
        ...(group==="overall"?{published:ref.best,target:ref.goal}:{})});
    }
  }
  return scores;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(!files.length || files.length===3,"Supply LoCoMo, opening and expanded replays together");
  const read=file=>readFileSync(file,"utf8").trim().split("\n").map(JSON.parse);
  const locomo=load("locomo");
  if (files.length) assert.deepEqual(read(files[0]),locomo);
  console.table(compareLocomo(locomo));
  for (const [i,index] of ["opening","expanded"].entries()) {
    const scores=compareBlend(index,load("blend-"+index),files.length?read(files[i+1]):null);
    console.table(scores.filter(r=>r.group==="overall"));
  }
}
