// Fixed candidate set and identical source labels on both sides.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load, metrics } from "./score.mjs";

const keys = pairs=>pairs.map(pair=>pair.join("/"));
const sessions = pairs=>[...new Set(pairs.slice(0,5).map(([s])=>s))];

export function compareRerank(rows) {
  return compare(rows,"neighbors-5",20);
}

export function compareDeeper(rows) {
  return compare(rows,"rerank",40);
}

function compare(rows,baseline,depth) {
  const controls = new Map(load(baseline).map(row=>[row.id,row]));
  const history = new Map(load("hybrid").map(row=>[row.id,row]));
  const types = new Map(load("longmemeval").map(row=>[row.id,row.type]));
  assert.equal(rows.length,controls.size);
  assert.equal(new Set(rows.map(row=>row.id)).size,controls.size);
  const scored = rows.map(({id,supporting,citations})=>{
    const original = controls.get(id);
    assert.deepEqual(supporting,original.supporting);
    const previous = original.citations;
    const fixed = baseline==="rerank" ? 10 : 1;
    assert.deepEqual(citations.slice(0,fixed),previous.slice(0,fixed));
    assert.deepEqual(citations.slice(depth),previous.slice(depth));
    assert.deepEqual(citations.slice(0,depth).sort(),previous.slice(0,depth).sort());
    const {split,gold} = history.get(id);
    const rank = pairs=>{
      const labels = keys(supporting);
      const order = keys(pairs);
      return {...metrics(labels,order,5),all10:metrics(labels,order,10).all,at20:metrics(labels,order,20),
        sessions:metrics(gold,sessions(pairs),5).all};
    };
    const ceiling = supporting.length<=5 && metrics(keys(supporting),keys(previous),depth).all;
    return {split,type:types.get(id),before:rank(previous),after:rank(citations),
      ceiling,readbacks:citations.length};
  });
  return ["overall","dev","reserved",...new Set(types.values())].map(group=>{
    const part = scored.filter(r=>group==="overall" || r.split===group || r.type===group);
    const sum = fn=>part.reduce((n,r)=>n+Number(fn(r)),0);
    return {group,n:part.length,before:sum(r=>r.before.all),after:sum(r=>r.after.all),
      gains:sum(r=>r.after.all>r.before.all),losses:sum(r=>r.after.all<r.before.all),
      anyBefore:sum(r=>r.before.any),anyAfter:sum(r=>r.after.any),
      before10:sum(r=>r.before.all10),after10:sum(r=>r.after.all10),
      before20:sum(r=>r.before.at20.all),after20:sum(r=>r.after.at20.all),
      gains20:sum(r=>r.after.at20.all>r.before.at20.all),losses20:sum(r=>r.after.at20.all<r.before.at20.all),
      anyBefore20:sum(r=>r.before.at20.any),anyAfter20:sum(r=>r.after.at20.any),
      sessionsBefore:sum(r=>r.before.sessions),sessionsAfter:sum(r=>r.after.sessions),
      ceiling:sum(r=>r.ceiling),readbacks:sum(r=>r.readbacks)};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const deeper = process.argv[2]==="--deeper";
  const file = process.argv[deeper ? 3 : 2];
  const rows = file
    ? readFileSync(file,"utf8").trim().split("\n").map(line=>JSON.parse(line))
    : load(deeper ? "deeper" : "rerank");
  console.table(deeper ? compareDeeper(rows) : compareRerank(rows));
}
