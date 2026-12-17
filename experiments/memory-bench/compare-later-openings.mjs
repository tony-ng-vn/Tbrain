import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { interval } from "./compare-indexing.mjs";
import { comparePersonalTail, compareTails } from "./compare-personal-tail.mjs";
import { load } from "./score.mjs";

// Preserve the relative order of all prior matches. Only the fifty-result
// cutoff can displace a citation. Each insertion must be an opening.
export function insertOpenings(before,tail) {
  return insertContext(before,tail,true);
}

export function insertContext(before,tail,opening) {
  assert.ok(before.length>=40 && Array.isArray(tail) && tail.length<=10);
  const prior=new Set(before.map(String));
  const retained=tail.filter(pair=>prior.has(String(pair)));
  assert.ok(retained.length<tail.length);
  assert.deepEqual(retained,before.slice(40,40+retained.length));
  const episodes=new Set();
  for (const pair of tail) if (!prior.has(String(pair))) {
    assert.equal(pair[1]===0,opening);
    assert.ok(!episodes.has(pair[0]));
    episodes.add(pair[0]);
  }
  const after=before.slice(0,40).concat(tail);
  assert.equal(after.length,Math.min(50,before.length+tail.length-retained.length));
  assert.equal(new Set(after.map(String)).size,after.length);
  return after;
}

export function compareOpenings(changes,opening,expanded) {
  const {rankings}=comparePersonalTail(load("personal-tail"));
  // With at most one vector per conversation no opening can qualify.
  assert.ok(changes.every(r=>r.index==="expanded"));
  // A net gain at fifty can hide a loss at an intermediate cutoff.
  const depths=Array.from({length:11},(_,i)=>40+i);
  const result=compareTails(rankings,insertOpenings,changes,opening,expanded,depths);
  const counts={added:0,displaced:0,addedSupport:0,displacedSupport:0};
  for (const [id,row] of result.rankings.get("expanded")) {
    const before=new Set(rankings.get("expanded").get(id).citations.map(String));
    const after=new Set(row.citations.map(String));
    const supporting=new Set(row.supporting.map(String));
    for (const key of after) if (!before.has(key)) {
      counts.added++;
      if (supporting.has(key)) counts.addedSupport++;
    }
    for (const key of before) if (!after.has(key)) {
      counts.displaced++;
      if (supporting.has(key)) counts.displacedSupport++;
    }
  }
  return {...result,counts};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(!files.length || files.length===2,"Supply opening and expanded replays together");
  const {stats,scores,counts}=compareOpenings(load("later-openings"),...files.map(path=>
    readFileSync(path,"utf8").trim().split("\n").map(JSON.parse)));
  console.table(stats);
  console.log(counts);
  console.table(scores.filter(r=>r.group==="overall" || r.k===50)
    .map(r=>r.k===50 && r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
}
