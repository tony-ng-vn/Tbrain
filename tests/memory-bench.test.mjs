import test from "node:test";
import assert from "node:assert/strict";
import { goals, load, metrics, summarize, target } from "../experiments/memory-bench/score.mjs";
import { rankSessions } from "../experiments/memory-bench/bm25.mjs";

test("session metrics count complete evidence, partial hits and empty responses separately", () => {
  assert.deepEqual(metrics([2,3],[1,2,3],2),{all:0,any:1,ndcg:0.5});
  assert.deepEqual(metrics([2,3],[2,3],2),{all:1,any:1,ndcg:1});
  assert.deepEqual(metrics([2],[],5),{all:0,any:0,ndcg:0});
  assert.throws(()=>metrics([2],[2,2],5));
  assert.throws(()=>metrics([],[],5));
});

test("the lab ranker ignores answer markers and suppresses zero scores", () => {
  const input = [[{content:"blue bicycle"}],[{content:"the red canoe",has_answer:true}]];
  assert.deepEqual(rankSessions("bicycles",input),{bm25:[0],combined:[0]});
  assert.deepEqual(rankSessions("absent",input),{bm25:[],combined:[]});
});

test("benchmark records preserve the denominator and per-question outcomes", () => {
  const rows = load("longmemeval");
  assert.equal(rows.length,470);
  assert.equal(rows.filter(r=>r.gold.length>5).length,3);
  for (const r of rows) {
    assert.ok(!r.id.endsWith("_abs"));
    for (const key of ["gold","literal","anyTerm","bm25","combined"]) {
      assert.ok(r[key].every(n=>Number.isSafeInteger(n) && n>=0));
    }
  }
  const summary = summarize(rows).filter(r=>r.type==="overall");
  assert.deepEqual(summary.map(r=>r.all5),[75,364,406,411]);
});

test("the published snapshot preserves all six boards and selects per-metric leaders", () => {
  const rows = load("aml");
  assert.equal(new Set(rows.map(r=>r.id)).size,289);
  assert.equal(new Set(rows.map(r=>r.board)).size,6);
  assert.equal(rows.reduce((n,r)=>n+Object.keys(r.values).length,0),8165);
  assert.equal(target(100,"score"),100);
  assert.equal(target(80,"score"),90);
  assert.equal(target(10,"throughput"),20);
  assert.throws(()=>target(101,"score"));
  const list = goals();
  assert.equal(list.find(g=>g.group==="AML2 textual" && g.metric==="D").goal,84.63);
  assert.equal(list.find(g=>g.group==="Mem0 LoCoMo" && g.metric==="searchP95").goal,0.1);
  const cue = list.filter(g=>g.group==="LongMemEval CueMap v0.7.5");
  assert.equal(cue.length,36);
  assert.equal(cue.find(g=>g.metric==="all5").goal,87.35);
  assert.equal(cue.find(g=>g.metric==="tokensP95").goal,3060);
  assert.equal(cue.find(g=>g.metric==="hit5").best,92.1);
});

test("episode results preserve paired labels, ranking order and strict coverage", () => {
  const rows = load("episodes");
  const reference = new Map(load("longmemeval").map(r=>[r.id,r.gold]));
  assert.equal(rows.length,470);
  assert.equal(new Set(rows.map(r=>r.id)).size,470);
  const changes = [0,0,0,0];
  for (const row of rows) {
    assert.deepEqual(row.gold,reference.get(row.id));
    const unique = [...new Set(row.literal)];
    assert.deepEqual(row.distinct.slice(0,unique.length),unique);
    const before = metrics(row.gold,row.distinct,5).all;
    const after = metrics(row.gold,row.episodes,5).all;
    changes[0] += before;
    changes[1] += after;
    changes[2] += Number(after>before);
    changes[3] += Number(after<before);
  }
  assert.deepEqual(changes,[333,422,95,6]);
  const ceilings = [10,20].map(k=>rows.filter(r=>r.gold.length<=5 && metrics(r.gold,r.episodes,k).all).length);
  assert.deepEqual(ceilings,[446,454]);
});

test("the strongest cleaned retrieval targets count complete and partial hits separately", () => {
  const rows = goals().filter(g=>g.group==="LongMemEval-S cleaned retrieval");
  const targetCount = key => Math.ceil(rows.find(r=>r.metric===key).goal*470/100-1e-7);
  assert.deepEqual(["all5","any5","all10","any10"].map(targetCount),[462,470,467,470]);
  assert.deepEqual(rows.find(r=>r.metric==="any10").names,["Grove hybrid"]);
  assert.equal(rows.find(r=>r.metric==="all5").names[0],"Attemory large Qwen3.5 9B");
  assert.equal(rows.find(r=>r.metric==="turnAll50").goal,99.575);
  assert.equal(rows.find(r=>r.metric==="ndcg10").goal,98.47);
});

test("ConvoMem distinguishes a partial match, an empty page and a short page",async()=>{
  const {scoreMessages}=await import("../experiments/memory-bench/compare-convomem.mjs");
  const cases=[
    {index:1,size:3,gold:[0,2],hits:[1,2]},
    {index:2,size:2,gold:[1],hits:[]},
  ];
  const result=scoreMessages(cases,"hits",10);
  assert.equal(result.hitRate,0.5);
  assert.equal(result.allEvidenceRecall,0);
  assert.equal(result.mrr,0.25);
  assert.equal(result.evidenceRecall,0.25);
  assert.equal(result.evidenceRecallMicro,1/3);
  assert.equal(result.precision,0.25);
  assert.equal(result.precisionMicro,0.5);
  assert.ok(Math.abs(result.ndcg-0.1934264)<1e-6);
  assert.equal(scoreMessages(cases,"hits",1).hitRate,0);
  for (const bad of [{gold:[]},{hits:[2,2]},{hits:[3]},{gold:[1,1]}]) {
    assert.throws(()=>scoreMessages([{...cases[0],...bad}],"hits",10));
  }
});

test("published ConvoMem message rankings reproduce every recorded score",async()=>{
  const {publishedMetrics}=await import("../experiments/memory-bench/compare-convomem.mjs");
  const rows=load("convomem-reported");
  const scores=publishedMetrics(rows,"reported");
  const group="ConvoMem 525 retrieval";
  const reference=load("studies").find(r=>r.group===group);
  assert.deepEqual(scores,reference.scores);
  assert.equal(goals().filter(r=>r.group===group).length,52);
});
test("MemPalace counts match the published totals before restricting the evidence labels",async()=>{
  const {palaceCounts}=await import("../experiments/memory-bench/palace-counts.mjs");
  const data=load("mempalace-support");
  assert.equal(data.filter(r=>r[2]===0).length,4);
  assert.equal(data.filter(r=>r[3]===0).length,8);
  const counts=palaceCounts(data);
  assert.equal(counts.length,1978);
  assert.equal(counts.filter(r=>r.hybrid>0).length,1832);
  assert.equal(counts.filter(r=>r.raw>0).length,1284);
  assert.throws(()=>palaceCounts(data.slice(1)));
  assert.throws(()=>palaceCounts(data.with(0,data[1])));
  assert.throws(()=>palaceCounts(data.with(0,data[0].with(5,2))));
  const target=goals().find(r=>r.group==="LoCoMo MemPalace sessions" && r.metric==="recall10");
  assert.equal(target.best,92.4);
  assert.equal(target.goal,96.2);
});

test("agent probes keep judgment, costs, and citation coverage separate",async()=>{
  const {tokens}=await import("../experiments/memory-bench/probe-bench.mjs");
  assert.deepEqual([2,6,10,14,18].map(tokens),[0,2,2,4,4]);
  const targets=goals().filter(r=>r.group==="Agent Memory Bench conv-26");
  assert.deepEqual(targets.map(r=>r.goal),[78.8,96.45,19.15,22.15,106,0.138]);
  assert.equal(load("agent-probes").length,6);
});

for (const name of ["episode-scope","serial-lookup"]) test(name+" balances both timing orders with identical complete results",()=>{
  const rows=load(name);
  assert.equal(rows.length,40);
  assert.equal(new Set(rows.map(r=>r.digest)).size,20);
  for (const [j,row] of rows.entries()) {
    const pass=Math.floor(j/20),i=j%20;
    assert.deepEqual([row.pass,row.i,row.order],[pass,i,(pass+i)%2]);
    assert.match(row.digest,/^[a-f0-9]{64}$/);
    assert.equal(row.digest,rows[i].digest);
    assert.ok(row.bytes>0 && row.bytes===rows[i].bytes);
    for (const key of ["anchor","follow","read","total"]) {
      assert.equal(row[key].length,2);
      assert.ok(row[key].every(n=>Number.isFinite(n) && n>0));
    }
    for (const k of [0,1]) {
      assert.ok(Math.abs(row.total[k]-row.anchor[k]-row.follow[k]-row.read[k])<0.001);
    }
  }
});

test("the text-only replay distinguishes missing hits from a cheap answer",async()=>{
  const {textSummary}=await import("../experiments/memory-bench/probe-bench.mjs");
  const rows=load("probe-text");
  assert.equal(rows.filter(r=>!r.literal.ids.length).length,93);
  assert.deepEqual(textSummary(rows).map(r=>[r.name,r.any,r.all,r.missing,r.tokenMedian]),[
    ["literal",16,13,2,0],["episodes",55,41,2,474],["two",55,43,2,461],["five",62,51,2,466],
    ["pair",46,39,2,107],["three",47,42,2,131],["window",58,50,2,216],
  ]);
  const questions=load("probe-questions");
  const complete=rows.filter(({five,window},i)=>{
    const {gold}=questions[i];
    return gold.length && gold.every(id=>five.ids.includes(id) || window.ids.includes(id));
  });
  assert.equal(complete.length,60);
  const fallback=rows.map(r=>({...r,five:r.literal.ids.length ? r.literal : r.five}));
  assert.equal(textSummary(fallback).find(r=>r.name==="five").all,47);
  assert.throws(()=>textSummary(rows.slice(1)));
});

test("retired benchmark data stays intact and separate from active metrics",async()=>{
  const {createHash}=await import("node:crypto");
  const {readFileSync}=await import("node:fs");
  const root=new URL("../archive/local-models/",import.meta.url);
  const files=readFileSync(new URL("SHA256SUMS",root),"utf8").trimEnd().split("\n");
  assert.equal(files.length,162);
  const paths=new Set();
  for (const line of files) {
    const [digest,path]=line.split("  ");
    assert.match(path,/^(memory|recall)-bench\/results\/[a-z0-9-]+\/[a-z0-9_.-]+$/i);
    const data=readFileSync(new URL(path,root));
    assert.equal(createHash("sha256").update(data).digest("hex"),digest,path);
    paths.add(path);
  }
  assert.equal(paths.size,files.length);
});

test("compact response costs count the same cited messages and a separate first read",async()=>{
  const {createHash}=await import("node:crypto");
  const controls=load("probe-text"),rows=load("compact");
  const median=xs=>{
    const sorted=xs.toSorted((a,b)=>a-b);
    return (sorted[xs.length/2-1]+sorted[xs.length/2])/2;
  };
  assert.equal(rows.length,900);
  for (const [key,expected] of [["five",[2958,1179,3270,1490]],["window",[1087,512,1399.5,825]],
    ["browse",[3112.5,1333,3413.5,1649.5]]]) {
    const group=rows.filter(r=>r.key===key);
    assert.equal(group.length,300);
    for (const [j,r] of group.entries()) {
      assert.equal(r.index,j<120?0:1+Math.floor((j-120)/20));
      assert.equal(r.i,j<120?j:j%20);
      for (const value of [r.full,r.compact,r.read,r.count]) assert.ok(Number.isInteger(value) && value>0);
      assert.match(r.digest,/^[a-f0-9]{64}$/);
      if (j<120 && key!=="browse") {
        const ids=controls[j][key].ids;
        assert.equal(r.count,ids.length);
        assert.equal(r.digest,createHash("sha256").update(JSON.stringify(ids)).digest("hex"));
      }
    }
    const costs=[0,1].flatMap(n=>["full","compact"].map(k=>median(group.map(r=>r[k]+n*r.read))));
    assert.deepEqual(costs,expected);
  }
});

test("context budgets report losses and keep missing labels in the denominator",()=>{
  const [pilot,...rows]=load("context-limit");
  const total=rows.pop();
  assert.deepEqual(rows.map(r=>r.index),[1,2,3,4,5,6,7,8,9]);
  assert.deepEqual([pilot.n,pilot.graded,pilot.missing],[120,92,2]);
  assert.deepEqual([total.index,total.n,total.graded,total.missing],["additional",1208,1208,9]);
  for (const r of [pilot,...rows,total]) {
    assert.match(r.digest,/^[0-9a-f]{64}$/);
    assert.equal(r.expand.lost,0);
    assert.ok(r.split.all<=r.uncapped.all);
    for (const key of ["ten","split","expand","uncapped"]) {
      const arm=r[key];
      assert.equal(arm.all,r.ten.all+arm.gained-arm.lost);
      assert.ok(arm.all<=arm.any && arm.all<=r.graded-r.missing && arm.any<=r.graded);
      assert.ok(arm.tokens>0 && arm.bytes>0 && arm.p95>=arm.p50 && arm.p50>0);
      if (r===total) for (const metric of ["any","all","gained","lost"]) {
        assert.equal(arm[metric],rows.reduce((n,row)=>n+row[key][metric],0));
      }
    }
  }
  assert.equal(total.reads,rows.reduce((n,row)=>n+row.reads,0));
});

test("message search clears the ConvoMem complete-evidence thresholds with all 387 reported cases",async()=>{
  const {messageComparison}=await import("../experiments/memory-bench/compare-convomem.mjs");
  const metrics=messageComparison();
  assert.equal(metrics.length,52);
  assert.equal(metrics.filter(r=>r.messages>=r.goal).length,27);
  for (const key of ["mrr5","mrr10","ndcg5","ndcg10"]) {
    const {messages,goal}=metrics.find(r=>r.metric===key);
    assert.ok(messages>=goal);
  }
  const reference=load("convomem-reported");
  const matches=load("convomem-messages");
  assert.equal(matches.filter((r,i)=>reference[i].gold.includes(r.messages[0])).length,296);
  for (const [k,counts] of [[5,[297,338,351]],[10,[340,344,370]]]) {
    const row=metrics.find(r=>r.metric==="allEvidenceRecall"+k);
    assert.deepEqual([row.reported,row.episodes,row.messages].map(x=>Math.round(x*387/100)),counts);
    assert.ok(row.messages>=row.goal);
  }
  const precision=metrics.find(r=>r.metric==="precision10");
  assert.ok(precision.messages<precision.episodes);
});

test("remaining context recovers complete sets at ten with a precision cost",async()=>{
  const {messageComparison}=await import("../experiments/memory-bench/compare-convomem.mjs");
  const before=messageComparison();
  const after=messageComparison({remaining:true});
  assert.equal(after.filter(r=>r.messages>=r.goal).length,33);
  const score=(rows,name)=>rows.find(r=>r.metric===name).messages;
  assert.equal(Math.round(score(after,"allEvidenceRecall10")*387/100),373);
  assert.ok(score(after,"precision10")<score(before,"precision10"));
  for (const category of ["user","abstention","assistant_facts"]) {
    for (const key of ["allEvidenceRecallAt10","evidenceRecallAt10","hitAt10"]) {
      assert.equal(score(after,category+"."+key),100);
    }
  }
  const pages=load("convomem-remaining");
  assert.equal(pages.length,113);
  assert.equal(pages.reduce((n,r)=>n+r.neighbors.length,0),380);
});

test("pooled ConvoMem targets separate current evidence, history and cross-persona errors",()=>{
  const rows=load("pooled");
  assert.equal(rows.length,7);
  const list=goals().filter(r=>r.group.startsWith("ConvoMem pooled "));
  assert.equal(list.length,98);
  for (const {reference,tbrain} of rows) {
    assert.deepEqual(Object.keys(reference),Object.keys(tbrain));
    for (const scores of [reference,tbrain]) for (const value of Object.values(scores)) assert.ok(value>=0 && value<=1);
  }
  const goal=(task,key)=>list.find(g=>g.group==="ConvoMem pooled "+task && g.metric===key).goal;
  assert.equal(goal("changing_evidence","hit_rate_at_10"),72.5);
  assert.equal(goal("changing_evidence_history","hit_rate_at_10"),90);
  assert.equal(goal("overall","mean_foreign_persona_fraction_at_50"),17.7);
  assert.equal(Math.round(goal("overall","hit_rate_at_10")*3.6),284);
});
