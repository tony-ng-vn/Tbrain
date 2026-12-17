// Cross the indexing choice with the ranking choice on the same questions.
// Keep the one-message-per-session results separate from reranked messages.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load, metrics } from "./score.mjs";

const keyed = rows=>new Map(rows.map(row=>[row.id,row]));
const histories = keyed(load("hybrid"));
const messages = keyed(load("deeper"));
const types = keyed(load("longmemeval"));
const ids = pairs=>pairs.map(p=>p.join("/"));

export function checked(rows,cap=5) {
  const index = keyed(rows);
  assert.equal(rows.length,histories.size);
  assert.equal(index.size,histories.size);
  for (const [id,reference] of messages) {
    const row = index.get(id);
    assert.deepEqual(row.supporting,reference.supporting);
    assert.ok(row.citations.length<=50);
    const counts = new Map();
    for (const pair of row.citations) {
      assert.ok(Array.isArray(pair) && pair.length===2 && pair.every(n=>Number.isSafeInteger(n) && n>=0));
      const [episode] = pair;
      counts.set(episode,(counts.get(episode) ?? 0)+1);
      assert.ok(counts.get(episode)<=cap);
    }
    assert.equal(new Set(ids(row.citations)).size,row.citations.length);
  }
  return index;
}

function sameCandidates(before,after) {
  assert.deepEqual(after[0],before[0]);
  assert.deepEqual(ids(after.slice(0,40)).sort(),ids(before.slice(0,40)).sort());
  assert.deepEqual(after.slice(40),before.slice(40));
}

export function compareIndexing(controlRows,openingRows,userRows) {
  const controls = checked(controlRows);
  const opening = checked(openingRows);
  const users = checked(userRows);
  const counts = [];
  for (const [id,base] of histories) {
    const control = controls.get(id);
    const user = users.get(id);
    for (const key of ["split","gold","episodes","passages"]) assert.deepEqual(control[key],base[key]);
    const {hybrid,indexed} = control;
    assert.ok(hybrid.length<=20 && new Set(hybrid).size===hybrid.length);
    assert.ok(hybrid.every(n=>Number.isSafeInteger(n) && n>=0));
    if (base.episodes.length) assert.equal(hybrid[0],base.episodes[0]);
    counts.push([id,indexed]);
    const {citations:before,...a} = control;
    const {citations:after,...b} = user;
    assert.deepEqual(b,a);
    sameCandidates(before,after);
    sameCandidates(messages.get(id).citations,opening.get(id).citations);
  }
  // Digest of [question ID, nonblank user turn count] from the pinned file.
  assert.equal(createHash("sha256").update(JSON.stringify(counts.sort())).digest("hex"),
    "3c4f95850075225fccf9db4e7a741e8f7537d95e59a0f84d7c4ae7cbea247510");

  return summarizePairs([
    ["index / sessions",histories,controls],
    ["index / messages",messages,controls],
    ["rerank / openings",messages,opening],
    ["rerank / all users",controls,users],
  ]);
}

export function summarizePairs(pairs,depths=[5,10,20,50]) {
  const result = [];
  for (const [change,from,to] of pairs) {
    const sessions = from===histories;
    for (const k of sessions ? [5,10,20] : depths) {
      const scored = [...from].map(([id,prev])=>{
        const score = row=>sessions ? metrics(prev.gold,row.hybrid,k) : metrics(ids(prev.supporting),ids(row.citations),k);
        return {split:histories.get(id).split,type:types.get(id).type,b:score(prev),a:score(to.get(id))};
      });
      for (const group of ["overall","dev","reserved",...new Set(scored.map(r=>r.type))]) {
        const part = scored.filter(r=>group==="overall" || r.split===group || r.type===group);
        const sum = fn=>part.reduce((n,r)=>n+Number(fn(r)),0);
        result.push({change,k,group,n:part.length,before:sum(r=>r.b.all),after:sum(r=>r.a.all),
          gains:sum(r=>r.a.all>r.b.all),losses:sum(r=>r.a.all<r.b.all),
          anyBefore:sum(r=>r.b.any),anyAfter:sum(r=>r.a.any)});
      }
    }
  }
  return result;
}

// Bootstrap the gain in complete hits using paired question outcomes.
// A resampled question contributes +1, -1 or zero to this difference.
export function interval({n,gains,losses}) {
  let seed = 1729;
  const deltas = [];
  for (let i=0;i<10000;i++) {
    let delta = 0;
    for (let j=0;j<n;j++) {
      seed = seed*16807%2147483647;
      const pick = n*seed/2147483647;
      delta += pick<gains ? 1 : pick<gains+losses ? -1 : 0;
    }
    deltas.push(delta);
  }
  deltas.sort((a,b)=>a-b);
  return [deltas[249],deltas[9749]];
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const read = (path,name)=>path ? readFileSync(path,"utf8").trim().split("\n").map(JSON.parse) : load(name);
  const rows = compareIndexing(load("users-control"),read(process.argv[2],"events"),read(process.argv[3],"users"));
  console.table(rows.filter(r=>r.group==="overall" || r.k===5)
    .map(r=>r.k===5 && r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
}
