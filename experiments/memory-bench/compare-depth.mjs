import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { applyOrders } from "./compare-adjacent.mjs";
import { interval } from "./compare-blend.mjs";
import { conversationRows, contextualOrder } from "./compare-contextual.mjs";
import { scoreCases } from "./compare-wide.mjs";
import { goals, load } from "./score.mjs";

// Positions refer to the combined order. No replacement, omission or
// repetition is permitted, even on a short history.
export function depthOrder(order,positions) {
  assert.deepEqual([...positions].sort((a,b)=>a-b),order.slice(5,20).map((_,i)=>i+5));
  return [...order.slice(0,5),...positions.map(i=>order[i]),...order.slice(20)];
}

export function depthControl(index) {
  const prior=load("combined-"+index);
  if (index==="locomo") return conversationRows(prior);
  const wide=load("wide-"+index);
  const rows=applyOrders(load("blend-"+index),load("adjacent-"+index));
  assert.equal(rows.length,470);
  return rows.map(({id,mixed},i)=>{
    assert.equal(id,prior[i][0]);
    assert.equal(id,wide[i].id);
    return {id,wide:wide[i].wide,mixed,order:contextualOrder(mixed,prior[i][1])};
  });
}

function rankedRows(index,replay,repeated=false) {
  const changes=load((repeated?"repeated-":"depth-")+index);
  const control=repeated ? rankedRows(index).current : depthControl(index);
  assert.equal(control.length,changes.length);
  const current=control.map((r,i)=>{
    const key=r.id===undefined?[r.index,r.q]:[r.id];
    assert.deepEqual(changes[i].slice(0,-1),key);
    return {...r,order:depthOrder(r.order,changes[i].at(-1))};
  });
  if (replay) {
    assert.equal(replay.length,current.length);
    current.forEach((row,i)=>assert.deepEqual(replay[i],row));
  }
  return {control,current};
}

// Reproduce the native MemPalace totals (including empty evidence), then
// take only the strict evidence sets shared with this reader.
export function palaceCounts(rows=load("mempalace-support")) {
  const eligible=load("locomo");
  const counts=[];
  let hybrid=0,raw=0;
  assert.equal(rows.length,1986);
  assert.equal(new Set(rows.map(([i,q])=>i+"/"+q)).size,rows.length);
  for (const [index,q,n,strict,h,a,r,b] of rows) {
    for (const [total,x,y] of [[n,h,r],[strict,a,b]]) {
      assert.ok([total,x,y].every(k=>Number.isInteger(k) && k>=0 && k<=total));
    }
    hybrid+=n?h/n:1;
    raw+=n?r/n:1;
    if (!strict) continue;
    const row=eligible[counts.length];
    assert.deepEqual([index,q,strict],[row.index,row.q,row.gold.length]);
    counts.push({hybrid:a,raw:b});
  }
  assert.equal(counts.length,1978);
  assert.equal(+(100*hybrid/rows.length).toFixed(1),88.9);
  assert.equal(+(100*raw/rows.length).toFixed(1),60.3);
  return counts;
}

const covered=({gold,wide,order},k=10)=>gold.filter(id=>order.slice(0,k).some(i=>wide[i]===id)).length;

// Count the questions that can possibly be recovered without expanding
// the candidate list. Keep complete and partial misses separate.
function diagnose(rows) {
  return ["overall","first six","last four"].map(group=>{
    const part=rows.filter(r=>group==="overall" || (r.index<6)===(group==="first six"));
    const misses=part.filter(r=>!covered(r));
    const partial=part.filter(r=>covered(r)>0 && covered(r)<r.gold.length);
    return {group,misses:misses.length,foundBy20:misses.filter(r=>covered(r,20)>0).length,
      partial:partial.length,allBy20:partial.filter(r=>covered(r,20)===r.gold.length).length,
      absent:part.filter(r=>covered(r,r.order.length)<r.gold.length).length};
  });
}
const percent=x=>+(100*x).toFixed(4);

function compareSessions(control,current,repeated) {
  const baseline=repeated?"deep":"combined";
  const candidate=repeated?"repeated":"deep";
  const hebb=load("hebb-support"),palace=palaceCounts();
  const targets=goals().filter(g=>g.group==="LoCoMo Hebb Mind v4");
  const cases=current.map((row,i)=>{
    const [index,q,count]=hebb[i];
    assert.deepEqual([index,q],[row.index,row.q]);
    return {index,n:row.gold.length,hebb:count,...palace[i],[baseline]:covered(control[i]),[candidate]:covered(row)};
  });
  const scores=[];
  for (const group of ["overall","first six","last four"]) {
    const part=cases.filter(r=>group==="overall" || (r.index<6)===(group==="first six"));
    for (const reference of [baseline,"hebb","hybrid","raw"]) {
      for (const metric of ["hit10","recall10","all10"]) {
        const score=(r,key)=>metric==="hit10"?Number(r[key]>0):metric==="all10"?Number(r[key]===r.n):r[key]/r.n;
        const mean=key=>part.reduce((sum,r)=>sum+score(r,key),0)/part.length;
        const delta=r=>score(r,candidate)-score(r,reference);
        const clusters=change=>[...new Set(part.map(r=>r.index))].map(index=>{
          const rows=part.filter(r=>r.index===index);
          return {n:rows.length,delta:rows.reduce((sum,r)=>sum+change(r),0)};
        });
        const target=group==="overall" && reference==="hebb" && targets.find(t=>t.metric===metric);
        if (target) assert.ok(Math.abs(100*mean(reference)-target.best)<1e-8);
        // The shared session labels allow an exact miss budget even when
        // the source reports only fractional recall. Never round a half
        // miss up to a whole miss or use the displayed percentage.
        const binary=metric!=="recall10" && reference!==baseline && group==="overall";
        const misses=key=>part.filter(r=>!score(r,key)).length;
        const allowed=binary && Math.floor(misses(reference)/2);
        scores.push({group,reference,metric,n:part.length,before:percent(mean(reference)),[candidate]:percent(mean(candidate)),
          gains:part.filter(r=>delta(r)>0).length,losses:part.filter(r=>delta(r)<0).length,
          paired95:interval(clusters(delta)).join(" to "),
          // Positive margins mean the new error is less than half the reference error.
          ...(reference!==baseline && {halfError95:interval(clusters(r=>
            (1-score(r,reference))/2-(1-score(r,candidate)))).join(" to ")}),
          ...(binary && {misses:misses(candidate),allowed,withinBudget:misses(candidate)<=allowed}),
          ...(target && {target:target.goal,met:100*mean(candidate)>=target.goal})});
      }
    }
  }
  return scores;
}

// Keep history-level regressions visible even if another question in
// the same history replaces the lost complete hit.
function breakdown(control,current,key) {
  const groups=new Map();
  for (const [i,row] of current.entries()) {
    const id=row[key];
    if (!groups.has(id)) groups.set(id,{[key]:id,n:0,gains:0,losses:0});
    const group=groups.get(id);
    const before=covered(control[i])===row.gold.length;
    const after=covered(row)===row.gold.length;
    group.n++;
    if (after && !before) group.gains++;
    if (before && !after) group.losses++;
  }
  return [...groups.values()].sort((a,b)=>a[key]-b[key]);
}

export function scoreDepth(replays=[],repeated=false) {
  assert.ok(!replays.length || replays.length===3);
  const {control,current}=rankedRows("locomo",replays[0],repeated);
  const users=new Map(load("users").map(r=>[r.id,r]));
  const transfer=["expanded","opening"].flatMap((index,j)=>{
    const {control,current}=rankedRows(index,replays[j+1],repeated);
    const cases=current.map(({id,wide,order},i)=>{
      const {split,gold,supporting}=users.get(id);
      return {split,gold,supporting,previous:control[i].order.map(k=>wide[k]),ranked:order.map(k=>wide[k])};
    });
    return scoreCases(index,cases,[true],[5,10,20]);
  });
  return {locomo:compareSessions(control,current,repeated),transfer,misses:diagnose(current),
    histories:breakdown(control,current,"index"),categories:breakdown(control,current,"category")};
}

export function depthTimes(samples=load("depth-times"),repeated=false,identical=false) {
  const {control,current}=rankedRows("locomo",null,repeated);
  assert.equal(samples.length,Math.ceil(control.length/9));
  const cases=samples.map(({index,q,ids,ms},i)=>{
    const row=control[i*9];
    assert.deepEqual([index,q],[row.index,row.q]);
    assert.deepEqual(ids,[identical?current[i*9]:row,current[i*9]].map(r=>r.order.slice(0,10).map(k=>r.wide[k])));
    assert.ok(ms.length===2 && ms.every(t=>Number.isFinite(t) && t>0));
    return {ms,hits:ids.map(list=>list.some(id=>row.gold.includes(id)))};
  }).slice(4);
  return (identical?["separate","shared"]:repeated?["deep","repeated"]:["combined","deep"]).map((reader,j)=>{
    const times=cases.map(r=>r.ms[j]).sort((a,b)=>a-b);
    const quantile=p=>+times[Math.ceil(times.length*p)-1].toFixed(2);
    const hits=cases.filter(r=>r.hits[j]);
    return {reader,n:cases.length,median:quantile(.5),p95:quantile(.95),hits:hits.length,
      within100:hits.filter(r=>r.ms[j]<=100).length,within150:hits.filter(r=>r.ms[j]<=150).length};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  const repeated=files[0]==="--repeated";
  if (repeated) files.shift();
  assert.ok([0,3,4].includes(files.length));
  const read=p=>readFileSync(p,"utf8").trim().split("\n").map(JSON.parse);
  const {locomo,transfer,misses,histories,categories}=scoreDepth(files.slice(0,3).map(read),repeated);
  console.table(locomo.filter(r=>r.group==="overall" || r.reference===(repeated?"deep":"combined")));
  console.table(misses);
  console.table(histories);
  console.table(categories);
  console.table(transfer.filter(r=>r.k===10));
  console.table(depthTimes(files.length===4?read(files[3]):load(repeated?"repeated-times":"depth-times"),repeated));
}
