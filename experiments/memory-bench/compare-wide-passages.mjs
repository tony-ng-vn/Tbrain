import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load } from "./score.mjs";
import { namedSummary, namedProbes } from "./compare-named.mjs";

// The regular reader leaves positions 11 through 20 in database order.
// Its first-page length, leading pair and first ten labels are pinned.
function wideRows(changes) {
  const baseline=load("named");
  const before=load("brief-support");
  const [lengths]=load("probe-lengths");
  const tail=Array.from({length:10},(_,i)=>10+i);
  assert.equal(changes.length,baseline.length);
  assert.equal(before.length,baseline.length);
  return changes.map(([index,q,order,extra,chars,additionalIds],i)=>{
    const ref=baseline[i];
    const [history,question,count,prior]=before[i];
    assert.deepEqual([index,q],[ref.index,ref.q]);
    assert.deepEqual([index,q],[history,question]);
    assert.deepEqual(order.slice(0,2),prior.slice(0,2));
    assert.deepEqual(extra,tail.filter(j=>extra.includes(j)));
    assert.equal(chars.length,10);
    if (index===0) {
      assert.equal(new Set(additionalIds).size,10);
      assert.deepEqual(additionalIds.map(id=>lengths[id]),chars);
    } else assert.equal(additionalIds,undefined);
    return {...ref,chars:ref.chars.concat(chars),matches:ref.matches.concat(extra),additionalIds,
      old:[count,prior.concat(tail)],current:[count,order]};
  });
}

export function widePassages(changes=load("wide-passages"),probes=load("wide-passage-probes"),replies=false) {
  const rows=wideRows(changes);
  const previous=replies ? wideRows(load("wide-passages")) : null;
  return compare(rows,probes,previous);
}

export function followups(changes=load("followups"),probes=load("followup-probes")) {
  const previous=wideRows(load("reply-orders"));
  return compare(followupRows(changes,previous),probes,previous);
}

export function followupRows(changes=load("followups"),previous=wideRows(load("reply-orders"))) {
  assert.equal(changes.length,previous.length);
  const positions=Array.from({length:20},(_,i)=>i);
  return previous.map((row,i)=>{
    const [index,q,permutation]=changes[i];
    const [count,order]=row.current;
    assert.deepEqual([index,q],[row.index,row.q]);
    assert.deepEqual(permutation.toSorted((a,b)=>a-b),positions);
    assert.deepEqual(permutation.slice(0,count),positions.slice(0,count));
    return {...row,current:[count,permutation.map(j=>order[j])]};
  });
}

export function singlePages(sizes=load("single-pages"),probes=load("single-probes")) {
  const previous=followupRows();
  assert.equal(sizes.length,previous.length);
  let shorter=0,deferredMatches=0;
  const rows=previous.map((row,i)=>{
    const [index,q,size]=sizes[i];
    const [count,order]=row.current;
    assert.deepEqual([index,q],[row.index,row.q]);
    if (size!==count) {
      assert.deepEqual([count,size],[2,1]);
      shorter++;
      if (row.matches.includes(order[1])) deferredMatches++;
    }
    return {...row,current:[size,order]};
  });
  return {...compare(rows,probes,previous),shorter,deferredMatches};
}

function compare(rows,probes,previous) {
  const summary=namedSummary(rows,[
    ["first",r=>r.index===0],["development",r=>r.index>0 && r.index<6],["last four",r=>r.index>=6],
  ],20,previous);
  const costs=namedProbes(rows,probes,load("brief-support-probes"));
  return {summary,costs};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  const replies=files[0]==="--replies";
  const score=files[0]==="--single" ? singlePages : files[0]==="--followups" ? followups : null;
  if (replies || score) files.shift();
  assert.ok(!files.length || files.length===2);
  const [orders,probes]=files.map(f=>readFileSync(f,"utf8").trim().split("\n").map(JSON.parse));
  const {summary,costs,...stats}=score ? score(orders,probes) : widePassages(orders??load(replies?"reply-orders":"wide-passages"),
    probes??load(replies?"reply-probes":"wide-passage-probes"),replies);
  if (score===singlePages) console.log(stats);
  console.table(summary);
  console.table(costs);
}
