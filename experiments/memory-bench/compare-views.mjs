import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { depthTimes } from "./compare-depth.mjs";
import { timingSummary } from "./compare-reuse.mjs";

export function viewTimes(rows) {
  const [before,after]=depthTimes(rows,true,true);
  const timed=rows.slice(4);
  assert.equal(after.hits,before.hits);
  const byOrder=[0,1].map(k=>timingSummary(timed.filter((_,i)=>i%2===k)).faster);
  return {...timingSummary(timed),byParity:byOrder,
    hits:after.hits,within100:[before.within100,after.within100],within150:[before.within150,after.within150]};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  for (const path of process.argv.slice(2)) {
    const rows=readFileSync(path,"utf8").trim().split("\n").map(JSON.parse);
    console.log(path,viewTimes(rows));
  }
}
