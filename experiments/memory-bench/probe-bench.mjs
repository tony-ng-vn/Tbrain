// Replay the logged Agent Memory Bench sample. Score evidence separately
// from the published reader's accuracy and adversarial refusals.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { goals, load } from "./score.mjs";

const textModes={literal:{mode:"literal"},episodes:{mode:"episodes"},
  two:{mode:"episodes",per_episode:2},five:{mode:"episodes",per_episode:5}};
const modes={passages:{mode:"passages"},brief:{mode:"passages",brief:true},
  blend:{mode:"blend"},deep:{mode:"blend",deep:true}};
const tenth=n=>+n.toFixed(1);
const sorted=xs=>xs.toSorted((a,b)=>a-b);
// Upstream uses Python's nearest-even rounding for characters / 4.
export function tokens(chars) {
  return chars%8===2 ? Math.floor(chars/4) : Math.round(chars/4);
}
function costs(ms,sizes) {
  assert.equal(ms.length,120);
  const times=sorted(ms),counts=sorted(sizes);
  return {searchP50Ms:tenth(times[60]),searchP95Ms:tenth(times[113]),
    tokenMedian:Math.floor((counts[59]+counts[60])/2)};
}

function pinned(path,hash) {
  const bytes=readFileSync(path);
  assert.equal(createHash("sha256").update(bytes).digest("hex"),hash);
  return bytes.toString();
}

export function inputs(corpus,log) {
  const [{sample_id,conversation,qa}]=JSON.parse(pinned(corpus,"79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4"));
  assert.equal(sample_id,"conv-26");
  const rows=pinned(log,"a88f9ba29ddbc351b889785b6622022675a41902483434e5cc2832c1fb94ac35").trim().split("\n").map(JSON.parse);
  assert.equal(rows.length,732);
  const questions=rows.slice(1,121).map(r=>{
    const matches=qa.flatMap((v,i)=>v.question.trim()===r.question.trim()?[i]:[]);
    assert.equal(matches.length,1);
    const [q]=matches;
    assert.equal(qa[q].category===5,r.adversarial);
    const gold=r.adversarial?[]:[...new Set(qa[q].evidence.flatMap(s=>s.split(";").map(v=>v.trim())))];
    return {q,adversarial:r.adversarial,gold};
  });
  const records=[];
  for (let i=0;i<rows.length;i+=122) {
    const probes=rows.slice(i+1,i+121);
    const summary=rows[i+121];
    assert.equal(summary.kind,"summary");
    assert.equal(summary.ingest_turns,419);
    for (const [j,r] of probes.entries()) {
      assert.equal(r.kind,"probe");
      assert.equal(r.system,summary.system);
      assert.equal(r.question,rows[j+1].question);
      assert.equal(r.adversarial,questions[j].adversarial);
      assert.equal(tokens(r.context_chars),r.memory_tokens);
    }
    const count=f=>probes.filter(f).length;
    assert.equal(count(r=>r.adversarial),28);
    const scores={correctPct:tenth(100*count(r=>!r.adversarial && r.correct)/92),
      refusalPct:tenth(100*count(r=>r.adversarial && r.abstained)/28),
      ...costs(probes.map(r=>1000*r.search_latency_s),probes.map(r=>r.memory_tokens)),
      ingestSeconds:+(summary.ingest_seconds/419).toFixed(3)};
    records.push({name:summary.label,track:summary.track,version:summary.version,
      disagreements:count(r=>r.disagreed),scores});
  }
  for (const key of Object.keys(conversation).filter(k=>/^session_\d+$/.test(k))) {
    conversation[key]=conversation[key].filter(t=>t.text?.trim());
  }
  const lengths={};
  for (const [key,turns] of Object.entries(conversation)) {
    if (!/^session_\d+$/.test(key)) continue;
    for (const t of turns) lengths[t.dia_id]=Array.from(format(conversation,t,key)).length;
  }
  assert.equal(Object.keys(lengths).length,419);
  return {lengths,conversation,queries:rows.slice(1,121).map(r=>r.question),questions,records};
}

export function format(conversation,t,k) {
  return "["+conversation[k+"_date_time"]+"] "+t.speaker+": "+t.text.trim();
}

export function probeSummary(rows=load("probe-results"),variants=modes) {
  const questions=load("probe-questions");
  const [lengths]=load("probe-lengths");
  assert.equal(questions.length,120);
  assert.equal(new Set(questions.map(r=>r.q)).size,120);
  assert.equal(questions.filter(r=>r.adversarial).length,28);
  assert.deepEqual(rows.map(r=>r.q),questions.map(r=>r.q));
  const targets=Object.fromEntries(goals().filter(r=>r.group==="Agent Memory Bench conv-26").map(r=>[r.metric,r.goal]));
  const cost=ids=>ids.reduce((n,id)=>n+lengths[id],Math.max(0,ids.length-1));
  return Object.keys(variants).map(name=>{
    let any=0,all=0,missing=0,timely=0,fit=0,prefix=0;
    const times=[],sizes=[];
    for (const [i,row] of rows.entries()) {
      const {ms,ids,chars}=row[name];
      assert.ok(Number.isFinite(ms) && ms>0);
      assert.ok(ids.length<=10 && ids.length===new Set(ids).size);
      assert.ok(ids.every(id=>Object.hasOwn(lengths,id)));
      assert.equal(chars,cost(ids));
      times.push(ms);
      sizes.push(tokens(chars));
      const {gold,adversarial}=questions[i];
      if (adversarial) continue;
      if (!gold.length) { missing++; continue; }
      assert.ok(gold.every(id=>Object.hasOwn(lengths,id)));
      if (gold.some(id=>ids.includes(id))) any++;
      // Upper bound for a separate hard cap, even with perfect ranking.
      if (tokens(cost(gold))<=targets.tokenMedian) fit++;
      if (gold.every(id=>ids.includes(id))) {
        all++;
        if (ms<=targets.searchP95Ms) timely++;
        const end=Math.max(...gold.map(id=>ids.indexOf(id)))+1;
        if (tokens(cost(ids.slice(0,end)))<=targets.tokenMedian) prefix++;
      }
    }
    return {name,any,all,missing,timely,fit,prefix,...costs(times,sizes)};
  });
}

export function textSummary(rows=load("probe-text")) {
  return probeSummary(rows,textModes);
}

async function replay({conversation,queries,questions},flag) {
  const {createTbrainTestDatabase}=await import("../../tests/helpers/tbrain-database.mjs");
  const {searchArchive}=await import("../../scripts/lib/tbrain-store.mjs");
  const {seed}=await import("./locomo-fixture.mjs");
  const text=flag==="--text";
  const variants=text ? textModes : modes;
  const {client,close}=await createTbrainTestDatabase();
  let model;
  try {
    if (!text) await client.query("drop index brain_dev.evidence_embedding_idx");
    const known=await seed(client,0,conversation,(t,k)=>format(conversation,t,k),{vectors:!text});
    assert.equal(known.size,419);
    const fail=()=>assert.fail("Unexpected inference in text replay");
    let deps={embedQuery:fail,scorePassages:fail};
    if (!text) {
      const {embedQuery,WEIGHTS_DTYPE}=await import("../../scripts/lib/embeddings.mjs");
      const {loadReranker,scoreBatches}=await import("../../scripts/lib/archive-rerank.mjs");
      assert.equal(WEIGHTS_DTYPE,"q8");
      model=await loadReranker();
      deps={embedQuery,scorePassages:(q,passages)=>scoreBatches(model,q,passages,true)};
      if (flag) modes.brief.rerank=true;
      if (flag==="--wide") modes.brief.wide=true;
    }
    const search=(query,opts)=>searchArchive(client,"brain_dev",{query,limit:10,...opts},deps);
    const names=Object.keys(variants);
    for (const opts of Object.values(variants)) await search("What books were discussed?",opts);
    for (const [i,query] of queries.entries()) {
      const row={q:questions[i].q};
      for (let j=0;j<names.length;j++) {
        const name=names[(i+j)%names.length];
        const start=performance.now();
        const {hits}=await search(query,variants[name]);
        const ms=performance.now()-start;
        const ids=hits.map(hit=>{
          const p=known.get(hit.id);
          assert.equal(hit.episode_id,p.episode);
          assert.equal(hit.read.arguments.id,p.id);
          assert.equal(hit.text,p.text);
          assert.equal(hit.speaker,p.speaker);
          return conversation["session_"+p.i][p.j].dia_id;
        });
        row[name]={ms,ids,chars:Array.from(hits.map(h=>h.text).join("\n")).length};
      }
      console.log(JSON.stringify(row));
    }
  } finally {
    await close();
    if (model) {
      for (const worker of model.workers) worker.close();
      await model.network.dispose();
    }
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (process.argv[2]) {
    assert.ok(process.argv.length===4 || (process.argv.length===5 && ["--rerank","--wide","--text"].includes(process.argv[4])),
      "Supply locomo10.json and probes.jsonl with optional --rerank, --wide or --text");
    const data=inputs(process.argv[2],process.argv[3]);
    assert.deepEqual(data.records,load("agent-probes"));
    assert.deepEqual(data.questions,load("probe-questions"));
    assert.deepEqual([data.lengths],load("probe-lengths"));
    await replay(data,process.argv[4]);
  } else console.table(probeSummary());
}
