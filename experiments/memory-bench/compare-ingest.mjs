import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { goals, load } from "./score.mjs";

// The published unit is wall time divided by the number of input turns.
// Compute that ratio separately for every complete run before aggregating.
export function ingestSummary(runs=load("turn-ingest")) {
  const target=goals().find(g=>g.group==="Agent Memory Bench conv-26" && g.metric==="ingestSeconds");
  const questions=load("probe-questions"),[lengths]=load("probe-lengths");
  const turns=Object.keys(lengths).length;
  assert.equal(turns,419);
  assert.equal(questions.length,120);
  assert.equal(questions.filter(q=>!q.adversarial).length,92);
  assert.deepEqual(runs.map(r=>r.threads),[2,6,6,2,2,6,6,2,2,6]);
  const results=runs.map(({threads,ms,archiveMs,verified,indexed,orders})=>{
    assert.ok(Number.isFinite(ms) && Number.isFinite(archiveMs) && archiveMs>0 && archiveMs<ms);
    assert.equal(verified,turns);
    assert.equal(indexed,turns);
    assert.equal(orders.length,questions.length);
    let any=0,complete=0;
    for (const [i,ids] of orders.entries()) {
      assert.ok(Array.isArray(ids) && ids.length===10 && new Set(ids).size===10);
      assert.ok(ids.every(id=>typeof id==="string" && Object.hasOwn(lengths,id)));
      const {gold,adversarial}=questions[i];
      if (adversarial || !gold.length) continue;
      if (gold.some(id=>ids.includes(id))) any++;
      if (gold.every(id=>ids.includes(id))) complete++;
    }
    return {threads,perTurn:ms/turns,archive:archiveMs/turns,any,complete};
  });
  return [2,6].map(threads=>{
    const part=results.filter(r=>r.threads===threads);
    const values=key=>part.map(r=>r[key]).sort((a,b)=>a-b);
    const cost=values("perTurn"),any=values("any"),all=values("complete");
    const round=x=>+x.toFixed(3);
    return {threads,runs:part.length,targetMs:round(target.goal*1000),
      minMs:round(cost[0]),medianMs:round(cost[2]),maxMs:round(cost[4]),
      belowTarget:cost.filter(ms=>ms<=target.goal*1000).length,archiveMedianMs:round(values("archive")[2]),
      minAny:any[0],maxAny:any[4],minComplete:all[0],maxComplete:all[4]};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const files=process.argv.slice(2);
  console.table(ingestSummary(files.length?files.map(p=>JSON.parse(readFileSync(p,"utf8"))):undefined));
}
