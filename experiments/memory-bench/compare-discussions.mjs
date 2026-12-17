// Save only changed citation orders. A replay must still match every field
// of all 470 histories in both runs, including the unchanged questions.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { checked, interval, summarizePairs } from "./compare-indexing.mjs";
import { load } from "./score.mjs";

// Split failures by the earliest obstacle to complete coverage at five.
// No permutation can fit a sixth supporting turn into the first five.
function remainingAtFive(index,after) {
  const counts={index,complete:0,overBudget:0,later:0,missingMessage:0,missingSession:0};
  for (const {supporting,citations} of after.values()) {
    const ranks=supporting.map(([s,t])=>citations.findIndex(([i,j])=>i===s && j===t));
    if (supporting.length>5) counts.overBudget++;
    else if (ranks.every(i=>i>=0 && i<5)) counts.complete++;
    else if (ranks.every(i=>i>=0)) counts.later++;
    else if (supporting.every(([s])=>citations.some(([i])=>i===s))) counts.missingMessage++;
    else counts.missingSession++;
  }
  return counts;
}

export function compareDiscussions(changes,opening,expanded) {
  const patch=new Map(changes.map(row=>[row.id,row]));
  assert.equal(patch.size,changes.length);
  const pairs=[];
  for (const [name,index,replay] of [["events","opening",opening],["users","expanded",expanded]]) {
    const before=checked(load(name));
    const expected=new Map(before);
    for (const [id,row] of patch) {
      assert.ok(before.has(id));
      const original=before.get(id);
      const citations=row[index];
      assert.notDeepEqual(citations,original.citations);
      assert.equal(citations[0][0],original.citations[0][0]);
      expected.set(id,{...original,citations});
    }
    const after=checked(replay ?? [...expected.values()]);
    if (replay) for (const [id,row] of expected) assert.deepEqual(after.get(id),row,id);
    pairs.push([index,before,after]);
  }
  return {scores:summarizePairs(pairs,[1,5,10,20,50]),
    remaining:pairs.map(([name,,after])=>remainingAtFive(name,after))};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(files.length===0 || files.length===2,"Supply both opening and expanded rankings or neither");
  const {scores,remaining}=compareDiscussions(load("discussions"),...files.map(path=>
    readFileSync(path,"utf8").trim().split("\n").map(JSON.parse)));
  console.table(remaining);
  console.table(scores.filter(r=>r.group==="overall" || (r.k===5 && ["dev","reserved"].includes(r.group)))
    .map(r=>r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
}
