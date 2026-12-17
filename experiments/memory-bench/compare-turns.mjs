// Session recall and supporting-turn recall answer different questions.
// Reject changes to session order instead of attributing them to citation choice.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load, metrics } from "./score.mjs";

function ids(pairs) {
  return pairs.map(pair=>{
    assert.ok(pair.length===2 && pair.every(n=>Number.isSafeInteger(n) && n>=0));
    return pair.join("/");
  });
}

export function compareTurns(rows) {
  const reference = new Map(load("hybrid").map(r=>[r.id,r]));
  const types = new Map(load("longmemeval").map(r=>[r.id,r.type]));
  assert.equal(rows.length,reference.size);
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  const scored = rows.map(row=>{
    const { split,hybrid } = reference.get(row.id);
    const gold = ids(row.supporting);
    const score = citations => {
      assert.deepEqual(citations.map(([i])=>i),hybrid);
      return metrics(gold,ids(citations),5);
    };
    const sessions = new Set(row.supporting.map(([i])=>i));
    const ceiling = sessions.size===gold.length && [...sessions].every(i=>hybrid.slice(0,5).includes(i));
    return { split,type:types.get(row.id),before:score(row.before),after:score(row.citations),ceiling };
  });
  return ["overall","dev","reserved",...new Set(types.values())].map(group=>{
    const part = scored.filter(r=>group==="overall" || r.split===group || r.type===group);
    const count = predicate => part.filter(predicate).length;
    return {group,n:part.length,before:count(r=>r.before.all),after:count(r=>r.after.all),
      gains:count(r=>r.after.all>r.before.all),losses:count(r=>r.after.all<r.before.all),
      anyBefore:count(r=>r.before.any),anyAfter:count(r=>r.after.any),ceiling:count(r=>r.ceiling)};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const rows = load("turns");
  if (process.argv[2]) {
    const run = readFileSync(process.argv[2],"utf8").trim().split("\n").map(line=>JSON.parse(line));
    assert.equal(run.length,rows.length);
    for (const [i,row] of rows.entries()) {
      assert.equal(run[i].id,row.id);
      assert.deepEqual(run[i].supporting,row.supporting);
      row.citations = run[i].citations;
    }
  }
  console.table(compareTurns(rows));
}
