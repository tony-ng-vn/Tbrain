// Measure CPU time separately from database retrieval. Fixed, consecutive
// turns make this a model workload, independent of search quality.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [file,root="."]=process.argv.slice(2);
const bytes=readFileSync(file);
assert.equal(createHash("sha256").update(bytes).digest("hex"),"79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4");
const lib=name=>import(pathToFileURL(resolve(root,"scripts/lib",name+".mjs")));
const {embedQuery,embedDocuments,disposeEmbeddingModel,WEIGHTS_DTYPE}=await lib("embeddings");
const {loadReranker,scoreBatches}=await lib("archive-rerank");
assert.equal(WEIGHTS_DTYPE,"q8");
const tasks=JSON.parse(bytes).flatMap(({qa,conversation})=>{
  const turns=Object.keys(conversation).filter(k=>/^session_\d+$/.test(k)).flatMap(k=>
    conversation[k].map(t=>"["+conversation[k+"_date_time"]+"] "+t.speaker+": "+t.text));
  return qa.slice(0,12).map(({question},i)=>[question,turns.slice(i*10,i*10+10)]);
});
assert.equal(tasks.length,120);
assert.ok(tasks.every(([,turns])=>turns.length===10));

const digest=createHash("sha256");
const record=value=>digest.update(JSON.stringify(value));
async function measure(fn) {
  const start=performance.now(),cpu=process.cpuUsage();
  for (const task of tasks) await fn(task);
  const {user,system}=process.cpuUsage(cpu);
  return {wallMs:Math.round(performance.now()-start),cpuMs:Math.round((user+system)/1000)};
}

const model=await loadReranker();
try {
  const query=async ([q,turns])=>{
    record(await embedQuery(q));
    record(await scoreBatches(model,q,turns.map(t=>t.slice(0,500)),true));
  };
  await query(tasks[0]);
  const questions=await measure(query);
  await embedDocuments(tasks[0][1].slice(0,2));
  const documents=await measure(async ([,turns])=>record(await embedDocuments(turns.slice(0,2))));
  console.log(JSON.stringify({threads:process.env.EMBEDDING_THREADS,workers:model.workers.length,
    questions,documents,sha256:digest.digest("hex")}));
} finally {
  for (const worker of model.workers) worker.close();
  await model.network.dispose();
  await disposeEmbeddingModel();
}
