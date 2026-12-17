// Time the whole search using one set of local weights. Only the scoring
// scheduler varies between arms. Never share query, ranking or score caches.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { embedQuery, WEIGHTS_DTYPE } from "../../scripts/lib/embeddings.mjs";
import { loadReranker, scoreBatches } from "../../scripts/lib/archive-rerank.mjs";
import { searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { inputs, format } from "./probe-bench.mjs";
import { seed } from "./locomo-fixture.mjs";
import { load } from "./score.mjs";

const [file,log,control,reverse]=process.argv.slice(2);
assert.ok(control && (!reverse || reverse==="--reverse"));
const {conversation,queries,questions}=inputs(file,log);
const reference=load("single-probes");
assert.equal(WEIGHTS_DTYPE,"q8");
const previous=await import(pathToFileURL(resolve(control,"scripts/lib/archive-rerank.mjs")));
const versions=[previous.scoreBatches,scoreBatches];
assert.notEqual(...versions);
const modes=[
  {mode:"passages",brief:true,wide:true,limit:10},
  {mode:"hybrid",per_episode:5,limit:20},
];
const model=await loadReranker("3");
const {client,close}=await createTbrainTestDatabase();
try {
  await client.query("drop index brain_dev.evidence_embedding_idx");
  const known=await seed(client,0,conversation,(t,k)=>format(conversation,t,k));
  async function pair(query,workers,mode,first,ref) {
    const session={...model,workers:model.workers.slice(0,workers)};
    const ms=[],scores=[[],[]],results=[];
    for (const j of [first,1-first]) {
      const scorePassages=async(q,texts)=>{
        const values=await versions[j](session,q,texts,mode===0);
        scores[j].push(values);
        return values;
      };
      const start=performance.now();
      results[j]=await searchArchive(client,"brain_dev",{query,rerank:true,...modes[mode]},{embedQuery,scorePassages});
      ms[j]=performance.now()-start;
    }
    assert.deepEqual(scores[0],scores[1]);
    assert.deepEqual(results[0],results[1]);
    const ids=results[0].hits.map(hit=>{
      const p=known.get(hit.id);
      assert.equal(hit.text,p.text);
      assert.equal(hit.episode_id,p.episode);
      assert.equal(hit.speaker,p.speaker);
      return conversation["session_"+p.i][p.j].dia_id;
    });
    if (ref && !mode) assert.deepEqual(ids,ref.brief.ids);
    if (mode) assert.deepEqual(scores[0].map(s=>s.length),[20]);
    return ms;
  }
  for (const mode of [0,1]) await pair("What books did Caroline read?",3,mode,0);
  for (const [i,query] of queries.entries()) {
    const q=questions[i].q;
    assert.equal(q,reference[i].q);
    const first=(i+Number(!!reverse))%2;
    const times=[];
    for (let j=0;j<3;j++) {
      const k=(i+j)%3;
      times[k]=await pair(query,k===2?3:2,k===1?1:0,first,reference[i]);
    }
    console.log(JSON.stringify([q,first,...times]));
  }
} finally {
  for (const worker of model.workers) worker.close();
  await model.network.dispose();
  await close();
}
