// Each position refers to a different conversation in the saved hybrid page.
// Reuse its turn for all three rankings so the scoring unit can change
// without changing the evidence returned.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { interval } from "./compare-indexing.mjs";
import { load, metrics } from "./score.mjs";

function keyed(rows) {
  const map=new Map(rows.map(r=>[r.id,r]));
  assert.equal(rows.length,470);
  assert.equal(map.size,rows.length);
  return map;
}

const users=keyed(load("users"));
const openings=keyed(load("hybrid"));

function checked(index,rows,replay) {
  assert.ok(["opening","expanded"].includes(index));
  const baseline=index==="opening" ? openings : users;
  const actual=replay && keyed(replay);
  const questions=[];
  for (const [id,{turns,previous,current}] of keyed(rows)) {
    const {hybrid,gold,split}=baseline.get(id);
    const {supporting}=users.get(id);
    assert.equal(turns.length,hybrid.length);
    assert.ok(turns.every(t=>Number.isSafeInteger(t) && t>=0));
    const pairs=turns.map((t,i)=>[hybrid[i],t]);
    for (const order of [previous,current]) {
      assert.equal(order.length,Math.min(10,hybrid.length));
      assert.equal(order[0],0);
      assert.equal(new Set(order).size,order.length);
      assert.ok(order.every(i=>Number.isSafeInteger(i) && i>=0 && i<hybrid.length));
    }
    if (actual) {
      const row=actual.get(id);
      assert.deepEqual(row.supporting,supporting,id);
      assert.deepEqual(row.citations.slice(0,10),current.map(i=>pairs[i]),id);
    }
    questions.push({split,gold,supporting,pairs,previous,current});
  }
  return questions;
}

export function remainingSessions(index,rows) {
  const counts={index,complete:0,overBudget:0,byTen:0,otherCandidate:0,missing:0};
  for (const {gold,pairs,current} of checked(index,rows)) {
    const ranked=current.map(i=>pairs[i][0]);
    if (gold.length>5) counts.overBudget++;
    else if (metrics(gold,ranked,5).all) counts.complete++;
    else if (metrics(gold,ranked,10).all) counts.byTen++;
    else if (metrics(gold,pairs.map(([s])=>s),20).all) counts.otherCandidate++;
    else counts.missing++;
  }
  return counts;
}

export function compareSessions(index,rows,replay) {
  const questions=checked(index,rows,replay);
  const result=[];
  for (const unit of ["session","message"]) for (const k of [5,10]) {
    const scored=questions.map(({split,gold,supporting,pairs,previous,current})=>{
      const score=ranked=>unit==="session" ? metrics(gold,ranked.map(([s])=>s),k)
        : metrics(supporting.map(String),ranked.map(String),k);
      return {split,plain:score(pairs),before:score(previous.map(i=>pairs[i])),after:score(current.map(i=>pairs[i]))};
    });
    for (const group of ["overall","dev","reserved"]) {
      const subset=scored.filter(r=>group==="overall" || r.split===group);
      const count=fn=>subset.filter(fn).length;
      result.push({index,unit,k,group,n:subset.length,
        plain:count(r=>r.plain.all),before:count(r=>r.before.all),after:count(r=>r.after.all),
        gains:count(r=>r.after.all>r.before.all),losses:count(r=>r.after.all<r.before.all),
        anyPlain:count(r=>r.plain.any),anyBefore:count(r=>r.before.any),anyAfter:count(r=>r.after.any)});
    }
  }
  return result;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(files.length===0 || files.length===2,"Supply both opening and expanded rankings or neither");
  const indexes=["opening","expanded"];
  console.table(indexes.map(index=>remainingSessions(index,load(index+"-sessions"))));
  const results=indexes.flatMap((index,i)=>compareSessions(index,load(index+"-sessions"),
    files[i] && readFileSync(files[i],"utf8").trim().split("\n").map(JSON.parse)));
  console.table(results.map(r=>r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
}
