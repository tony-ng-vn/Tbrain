// Fixed candidate set and identical source labels on both sides.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load, metrics } from "./score.mjs";

const keys = pairs=>pairs.map(pair=>pair.join("/"));
const sessions = pairs=>[...new Set(pairs.slice(0,5).map(([s])=>s))];

export function compareRerank(rows) {
  const controls = new Map(load("neighbors-5").map(row=>[row.id,row]));
  const history = new Map(load("hybrid").map(row=>[row.id,row]));
  const types = new Map(load("longmemeval").map(row=>[row.id,row.type]));
  assert.equal(rows.length,controls.size);
  assert.equal(new Set(rows.map(row=>row.id)).size,controls.size);
  const scored = rows.map(({id,supporting,citations})=>{
    const original = controls.get(id);
    assert.deepEqual(supporting,original.supporting);
    const previous = original.citations;
    assert.deepEqual(citations[0],previous[0]);
    assert.deepEqual(citations.slice(20),previous.slice(20));
    assert.deepEqual(citations.slice(0,20).sort(),previous.slice(0,20).sort());
    const {split,gold} = history.get(id);
    const rank = pairs=>{
      const labels = keys(supporting);
      const order = keys(pairs);
      return {...metrics(labels,order,5),all10:metrics(labels,order,10).all,
        sessions:metrics(gold,sessions(pairs),5).all};
    };
    const ceiling = supporting.length<=5 && metrics(keys(supporting),keys(previous),20).all;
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
      sessionsBefore:sum(r=>r.before.sessions),sessionsAfter:sum(r=>r.after.sessions),
      ceiling:sum(r=>r.ceiling),readbacks:sum(r=>r.readbacks)};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const rows = process.argv[2]
    ? readFileSync(process.argv[2],"utf8").trim().split("\n").map(line=>JSON.parse(line))
    : load("rerank");
  console.table(compareRerank(rows));
}
