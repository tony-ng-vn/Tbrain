import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { interval } from "./compare-indexing.mjs";
import { compareOpenings, insertContext } from "./compare-later-openings.mjs";
import { compareTails, replaceTail } from "./compare-personal-tail.mjs";
import { load } from "./score.mjs";

export function applyDetail(before,tail,{index,rule}) {
  if (rule==="amount") return replaceTail(before,tail);
  assert.equal(rule,"timeline");
  // A second vector from this conversation must support the follow-up.
  assert.equal(index,"expanded");
  return insertContext(before,tail,false);
}

export function compareHistoryDetails(changes,opening,expanded) {
  const {rankings}=compareOpenings(load("later-openings"));
  const depths=Array.from({length:11},(_,i)=>40+i);
  const result=compareTails(rankings,applyDetail,changes,opening,expanded,depths);
  // A query has a single preference, independent of the indexing budget.
  // Apply each disjoint set to the baseline to report its own effect.
  const kinds=new Map();
  for (const {id,rule} of changes) {
    if (kinds.has(id)) assert.equal(kinds.get(id),rule);
    kinds.set(id,rule);
  }
  const effects=["amount","timeline"].flatMap(rule=>{
    const subset=changes.filter(r=>r.rule===rule);
    const {scores,stats}=compareTails(rankings,applyDetail,subset);
    return scores.filter(r=>r.group==="overall" && r.k===50).map(r=>({
      rule,...stats.find(s=>s.index===r.change),gains:r.gains,losses:r.losses,
    }));
  });
  return {...result,effects};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  assert.ok(!files.length || files.length===2,"Supply opening and expanded replays together");
  const {stats,effects,scores}=compareHistoryDetails(load("history-details"),...files.map(path=>
    readFileSync(path,"utf8").trim().split("\n").map(JSON.parse)));
  console.table(stats);
  console.table(effects);
  console.table(scores.filter(r=>r.group==="overall" || r.k===50)
    .map(r=>r.k===50 && r.group==="overall" ? {...r,paired95:interval(r).join(" to ")} : r));
}
