import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { checked, interval, summarizePairs } from "./compare-indexing.mjs";
import { compareCountMessages } from "./compare-count-messages.mjs";
import { load } from "./score.mjs";

// A full forty-candidate window cannot change. On a shorter list new
// candidates can enter the reranker, but every old citation must survive.
export function expandMessages(before,{keep,tail}) {
  assert.ok(Number.isInteger(keep) && keep>=1 && keep<=before.length);
  assert.ok(Array.isArray(tail) && tail.length);
  assert.notDeepEqual(before[keep],tail[0]);
  const after=before.slice(0,keep).concat(tail);
  assert.ok(after.length>=before.length && after.length<=50);
  if (before.length>=40) assert.ok(keep>=40);
  else {
    const seen=new Set(after.map(String));
    assert.ok(before.every(p=>seen.has(String(p))));
  }
  return after;
}

export function compareDeepMessages(changes,opening,expanded) {
  const {rankings}=compareCountMessages(load("count-messages"));
  const updates=new Map(changes.map(r=>[r.index+"/"+r.id,r]));
  assert.equal(updates.size,changes.length);
  const pairs=[],stats=[];
  for (const [index,replay] of [["opening",opening],["expanded",expanded]]) {
    const before=rankings.get(index);
    const expected=[];
    let changed=0,reads=0,short=0;
    for (const [id,row] of before) {
      const key=index+"/"+id;
      const change=updates.get(key);
      const citations=change ? expandMessages(row.citations,change) : row.citations;
      if (updates.delete(key)) {
        changed++;
        if (change.keep<Math.min(40,row.citations.length)) short++;
      }
      reads+=citations.length;
      expected.push({...row,citations});
    }
    const after=checked(replay ?? expected,12);
    if (replay) for (const row of expected) assert.deepEqual(after.get(row.id),row,row.id);
    pairs.push([index,before,after]);
    stats.push({index,changed,reads,short});
  }
  assert.equal(updates.size,0,"Unknown index or question");
  return {stats,scores:summarizePairs(pairs,[5,10,20,40,50]),
    rankings:new Map(pairs.map(([index,,rows])=>[index,rows]))};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(!files.length || files.length===2,"Supply opening and expanded replays together");
  const {stats,scores}=compareDeepMessages(load("deep-messages"),...files.map(path=>
    readFileSync(path,"utf8").trim().split("\n").map(JSON.parse)));
  console.table(stats);
  console.table(scores.filter(r=>r.group==="overall" || r.k===50)
    .map(r=>r.k===50 && r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
}
