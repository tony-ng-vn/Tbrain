// Timings are [elapsed ms, process CPU ms]. The optional replay compares
// the same ordered excerpts without going through either application cache.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { load } from "./score.mjs";

export function summarizeBatches(rows) {
  assert.equal(rows.length,128);
  const history=new Map(load("hybrid").map(r=>[r.id,r.split]));
  for (const split of ["dev","reserved"]) {
    for (const index of ["opening","expanded"]) {
      const group=rows.filter(r=>r.index===index && r.split===split);
      assert.equal(group.length,32);
      assert.equal(new Set(group.map(r=>r.id)).size,32);
      for (const [n,row] of group.entries()) {
        assert.equal(row.n,n);
        assert.equal(history.get(row.id),split);
        assert.ok(row.pairs.length>=3 && row.pairs.length<=20);
        assert.equal(new Set(row.pairs.map(String)).size,row.pairs.length);
        for (const pair of row.pairs) assert.ok(Array.isArray(pair) && pair.length===2 &&
          pair.every(x=>Number.isSafeInteger(x) && x>=0));
        for (const stats of [row.serial,row.parallel]) {
          assert.ok(stats.length===2 && stats.every(x=>Number.isFinite(x) && x>0));
        }
      }
    }
  }
  const measured=rows.filter(r=>r.n>=2);
  return ["serial","parallel"].map(mode=>{
    const quantile=(i,p)=>+measured.map(r=>r[mode][i]).sort((a,b)=>a-b)[Math.ceil(p*measured.length)-1].toFixed(2);
    return {mode,n:measured.length,median:quantile(0,.5),p95:quantile(0,.95),p99:quantile(0,.99),medianCpu:quantile(1,.5)};
  });
}

async function replay(path,rows) {
  const file=readFileSync(path);
  assert.equal(createHash("sha256").update(file).digest("hex"),
    "d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442");
  const cases=new Map(JSON.parse(file).map(r=>[r.question_id,r]));
  const {loadReranker,scoreBatches}=await import("../../scripts/lib/archive-rerank.mjs");
  const model=await loadReranker("3");
  try {
    assert.equal(model.workers.length,3);
    const parallel=model.workers.map(run=>async inputs=>{
      const result=await run(inputs);
      assert.ok(Array.isArray(result) && result.length===inputs.input_ids.dims[0] &&
        result.every(Number.isFinite),"Worker did not return a full batch");
      return result;
    });
    for (const row of rows) {
      const {question,haystack_sessions:sessions}=cases.get(row.id);
      const texts=row.pairs.map(([i,j])=>sessions[i][j].content.slice(0,700));
      const scores={};
      for (const mode of row.n%2 ? ["parallel","serial"] : ["serial","parallel"]) {
        const start=performance.now(),cpu=process.cpuUsage();
        scores[mode]=await scoreBatches({...model,workers:mode==="parallel"?parallel:[]},question,texts);
        const elapsed=performance.now()-start,used=process.cpuUsage(cpu);
        row[mode]=[elapsed,(used.user+used.system)/1000];
      }
      assert.deepEqual(scores.parallel,scores.serial,row.id);
    }
  } finally {
    for (const worker of model.workers) worker.close();
    await model.network.dispose();
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const rows=load("rerank-batches");
  console.table(summarizeBatches(rows));
  if (process.argv[2]) {
    await replay(process.argv[2],rows);
    console.table(summarizeBatches(rows));
  }
}
