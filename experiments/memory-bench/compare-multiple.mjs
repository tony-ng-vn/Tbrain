// Compare a fixed message budget with the same number of one-per-session hits.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load, metrics } from "./score.mjs";

const ids = pairs => pairs.map(pair=>pair.join("/"));

export function compareMultiple(rows,cap=3) {
  assert.ok(cap===3 || cap===5);
  const baseline = new Map(load("turns").map(r=>[r.id,r]));
  const histories = new Map(load("hybrid").map(r=>[r.id,r]));
  const types = new Map(load("longmemeval").map(r=>[r.id,r.type]));
  assert.equal(rows.length,baseline.size);
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  const scores = rows.map(({id,supporting,citations})=>{
    const control = baseline.get(id);
    assert.deepEqual(supporting,control.supporting);
    assert.ok(citations.length<=50);
    const counts = new Map();
    const first = [];
    for (const pair of citations) {
      assert.ok(pair.length===2 && pair.every(n=>Number.isSafeInteger(n) && n>=0));
      const [session] = pair;
      if (!counts.has(session)) first.push(pair);
      counts.set(session,(counts.get(session) ?? 0)+1);
      assert.ok(counts.get(session)<=cap);
    }
    // The control stops after 20 results. A full 50-message page may contain
    // fewer distinct sessions, but an exhausted stream must include them all.
    const overlap = citations.length===50 ? Math.min(20,first.length) : 20;
    assert.deepEqual(first.slice(0,overlap),control.citations.slice(0,overlap));
    const {split,gold,hybrid} = histories.get(id);
    const turns = ids(supporting);
    const ranked = ids(citations);
    const visible = [...new Set(citations.slice(0,5).map(([i])=>i))];
    return {split,type:types.get(id),readbacks:ranked.length,distinct:visible.length,
      before:metrics(turns,ids(control.citations),5),after:metrics(turns,ranked,5),
      deep:metrics(turns,ranked,50),originalSessions:metrics(gold,hybrid,5).all,
      sessions:metrics(gold,visible,5).all,dedup:metrics(gold,[...counts.keys()],5).all};
  });
  return ["overall","dev","reserved",...new Set(types.values())].map(group=>{
    const part = scores.filter(r=>group==="overall" || r.split===group || r.type===group);
    const sum = fn => part.reduce((total,r)=>total+Number(fn(r)),0);
    return {group,n:part.length,before:sum(r=>r.before.all),after:sum(r=>r.after.all),
      gains:sum(r=>r.after.all>r.before.all),losses:sum(r=>r.after.all<r.before.all),
      anyBefore:sum(r=>r.before.any),anyAfter:sum(r=>r.after.any),all50:sum(r=>r.deep.all),
      originalSessions:sum(r=>r.originalSessions),sessions:sum(r=>r.sessions),dedup:sum(r=>r.dedup),
      distinct:sum(r=>r.distinct),readbacks:sum(r=>r.readbacks)};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const rows = process.argv[2]
    ? readFileSync(process.argv[2],"utf8").trim().split("\n").map(line=>JSON.parse(line))
    : load("multiple");
  console.table(compareMultiple(rows));
}
