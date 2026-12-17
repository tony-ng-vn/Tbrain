import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { checked, interval, summarizePairs } from "./compare-indexing.mjs";
import { compareDeepMessages } from "./compare-deep-messages.mjs";
import { load } from "./score.mjs";

export function replaceTail(before,tail) {
  assert.ok(Array.isArray(tail) && tail.length && tail.length===before.length-40);
  assert.notDeepEqual(tail,before.slice(40));
  const after=before.slice(0,40).concat(tail);
  assert.equal(new Set(after.map(String)).size,before.length);
  return after;
}

export function comparePersonalTail(changes,opening,expanded) {
  const {rankings}=compareDeepMessages(load("deep-messages"));
  return compareTails(rankings,replaceTail,changes,opening,expanded);
}

export function compareTails(rankings,apply,changes,opening,expanded,depths=[40,50]) {
  const updates=new Map(changes.map(r=>[r.index+"/"+r.id,r]));
  assert.equal(updates.size,changes.length);
  const pairs=[],stats=[];
  for (const [index,replay] of [["opening",opening],["expanded",expanded]]) {
    const before=rankings.get(index);
    const expected=[];
    let changed=0,membership=0,reads=0;
    for (const [id,row] of before) {
      const key=index+"/"+id;
      let citations=row.citations;
      if (updates.has(key)) {
        const change=updates.get(key);
        const {tail}=change;
        const prior=new Set(citations.slice(40).map(String));
        citations=apply(citations,tail,change);
        membership+=Number(tail.some(p=>!prior.has(String(p))));
        changed++;
        updates.delete(key);
      }
      reads+=citations.length;
      expected.push({...row,citations});
    }
    const after=checked(replay ?? expected,12);
    if (replay) for (const row of expected) assert.deepEqual(after.get(row.id),row,row.id);
    pairs.push([index,before,after]);
    stats.push({index,changed,membership,reads});
  }
  assert.equal(updates.size,0,"Unknown index or question");
  return {stats,scores:summarizePairs(pairs,depths),
    rankings:new Map(pairs.map(([index,,rows])=>[index,rows]))};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(!files.length || files.length===2,"Supply opening and expanded replays together");
  const {stats,scores}=comparePersonalTail(load("personal-tail"),...files.map(path=>
    readFileSync(path,"utf8").trim().split("\n").map(JSON.parse)));
  console.table(stats);
  console.table(scores.filter(r=>r.group==="overall" || r.k===50)
    .map(r=>r.k===50 && r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
}
