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

test("hybrid benchmark compares identical histories and preserves the first lexical result", async () => {
  const { compareHybrid } = await import("../experiments/memory-bench/compare-hybrid.mjs");
  const rows = load("hybrid");
  const [overall,dev,reserved] = compareHybrid(rows);
  assert.deepEqual([overall.n,dev.n,reserved.n],[470,237,233]);
  assert.deepEqual([overall.before,overall.after,overall.citations],[422,436,9310]);
  const [approx] = compareHybrid(load("hybrid-ann"));
  assert.deepEqual([approx.after,approx.citations],[433,9194]);
  assert.equal(overall.after,overall.before+overall.gains-overall.losses);
  assert.ok(overall.after>overall.before && reserved.after>reserved.before);
  assert.throws(()=>compareHybrid([...rows.slice(1),rows[1]]));
});

test("citation scoring requires every labeled turn and preserves the exact episode order", async () => {
  const { compareTurns } = await import("../experiments/memory-bench/compare-turns.mjs");
  const rows = load("turns");
  const [overall,,reserved] = compareTurns(rows);
  assert.equal(overall.n,470);
  assert.deepEqual([overall.before,overall.after,overall.gains,overall.losses],[210,258,54,6]);
  assert.equal(overall.after-overall.before,overall.gains-overall.losses);
  assert.ok(overall.after>overall.before && reserved.after>reserved.before);
  assert.ok(overall.after<=overall.ceiling && overall.ceiling<436);
  const bad = structuredClone(rows);
  bad[0].citations.reverse();
  assert.throws(()=>compareTurns(bad));
});

test("multiple citations compete for the same five slots without changing the first match per session", async () => {
  const { compareMultiple } = await import("../experiments/memory-bench/compare-multiple.mjs");
  const rows = load("multiple");
  const [overall,dev,reserved] = compareMultiple(rows);
  assert.deepEqual([overall.n,dev.n,reserved.n],[470,237,233]);
  assert.deepEqual([overall.before,overall.after,overall.gains,overall.losses],[258,326,77,9]);
  assert.deepEqual([overall.all50,overall.sessions,overall.dedup,overall.readbacks],[393,405,436,22348]);
  assert.equal(overall.after,overall.before+overall.gains-overall.losses);
  assert.ok(overall.after>overall.before && reserved.after>reserved.before);
  assert.ok(overall.sessions<overall.originalSessions && overall.originalSessions===436);
  for (const corrupt of [
    row=>row.supporting.pop(), row=>row.citations.reverse(),
    row=>row.citations.push(row.citations[0]), row=>row.citations.push([0,-1]),
    row=>row.citations.push(...[10,11,12].map(i=>[row.citations[0][0],i])),
  ]) {
    const row = structuredClone(rows[0]);
    corrupt(row);
    assert.throws(()=>compareMultiple([row,...rows.slice(1)]));
  }
});

test("hybrid extra citations are compared with identical limits, labels and first hits", async () => {
  const { compareNeighbors } = await import("../experiments/memory-bench/compare-neighbors.mjs");
  const after3 = load("neighbors-3");
  const after5 = load("neighbors-5");
  for (const [cap,after] of [[3,after3],[5,after5]]) {
    const [overall,dev,reserved] = compareNeighbors(after,cap);
    assert.deepEqual([overall.n,dev.n,reserved.n],[470,237,233]);
    assert.equal(overall.after50,overall.before50+overall.gains-overall.losses);
    assert.equal(overall.changed5,0);
    assert.deepEqual([overall.before50,overall.after50,overall.gains,overall.losses,overall.readbacks],
      cap===3 ? [393,410,19,2,22495] : [420,434,16,2,22879]);
    assert.ok(overall.after50>overall.before50 && reserved.after50>reserved.before50);
  }
  assert.throws(()=>compareNeighbors(after5,3));
  const bad = structuredClone(after3);
  bad[0].supporting.pop();
  assert.throws(()=>compareNeighbors(bad,3));
});

test("local reranking changes only the order of the original twenty passages", async () => {
  const { compareRerank } = await import("../experiments/memory-bench/compare-rerank.mjs");
  const baseline = load("neighbors-5");
  const [overall,,reserved] = compareRerank(load("rerank"));
  assert.deepEqual([overall.after,overall.gains,overall.losses,overall.readbacks],[365,43,4,22879]);
  assert.deepEqual([reserved.before,reserved.after,reserved.losses],[159,182,1]);
  const [identity] = compareRerank(baseline);
  assert.equal(identity.before,326);
  assert.equal(identity.ceiling,414);
  assert.equal(identity.gains+identity.losses,0);
  for (const change of [
    row=>row.supporting.pop(),
    row=>row.citations.reverse(),
    row=>row.citations[1]=row.citations[2],
    row=>row.citations.push([100,2]),
    row=>[row.citations[19],row.citations[20]]=[row.citations[20],row.citations[19]],
  ]) {
    const subset = [...baseline];
    const i = subset.findIndex(r=>r.citations.length>20);
    subset[i] = structuredClone(subset[i]);
    change(subset[i]);
    assert.throws(()=>compareRerank(subset));
  }
});

test("deeper ranking preserves its first ten hits and the candidate set through forty", async () => {
  const { compareDeeper } = await import("../experiments/memory-bench/compare-rerank.mjs");
  const rows = load("rerank");
  const [overall,,reserved] = compareDeeper(load("deeper"));
  assert.deepEqual([overall.before20,overall.after20,overall.gains20,overall.losses20],[416,426,11,1]);
  assert.deepEqual([reserved.before20,reserved.after20,reserved.losses20],[211,214,1]);
  assert.equal(overall.readbacks,22879);
  const [control] = compareDeeper(rows);
  assert.equal(control.before,365);
  assert.equal(control.after,365);
  const i = rows.findIndex(r=>r.citations.length>40);
  const swap = (a,b)=>{
    const x=rows[i].citations;
    [x[a],x[b]]=[x[b],x[a]];
  };
  swap(9,11);
  assert.throws(()=>compareDeeper(rows));
  swap(9,11);
  swap(10,39);
  assert.doesNotThrow(()=>compareDeeper(rows));
  swap(10,40);
  assert.throws(()=>compareDeeper(rows));
});

test("expanding the user index preserves opening batches and excludes blanks and replies", async ()=>{
  const { documentBatches } = await import("../experiments/memory-bench/hybrid-fixture.mjs");
  const turn=(content,role="user")=>({role,content});
  const cases=["51a45a95","118b2229"].map((question_id,i)=>({question_id,haystack_sessions:[
    [turn("   "),turn("reply","assistant"),turn("open"+i),turn("extra"+i),turn("open"+(1-i))],
    [turn("skip","assistant")],[turn("z".repeat(257)),turn("z".repeat(256)+"x")],
  ]}));
  const opening=[...documentBatches(cases,false)];
  assert.deepEqual(opening,[["open0","z".repeat(256)],["open1"]]);
  assert.deepEqual([...documentBatches(cases,true)],[...opening,["extra0"],["extra1"]]);
  const messages=Array.from({length:10},(_,i)=>turn(String(i)));
  const batches=[...documentBatches([{question_id:"51a45a95",haystack_sessions:[messages]}],true)];
  assert.deepEqual(batches.map(batch=>batch.length),[1,8,1]);
});

test("paired indexing results distinguish conversation recall from message recall", async ()=>{
  const { compareIndexing } = await import("../experiments/memory-bench/compare-indexing.mjs");
  const users = load("users");
  const before = load("users-control");
  const opening = load("events");
  const result = compareIndexing(before,opening,users);
  const five = result.filter(x=>x.group==="overall" && x.k===5);
  assert.deepEqual(five.map(r=>[r.before,r.after,r.gains,r.losses]),[
    [436,437,6,5],[365,361,4,8],[365,375,13,3],[361,367,9,3],
  ]);
  assert.deepEqual(result.filter(r=>r.group==="reserved" && r.k===5).map(r=>r.after),[218,178,187,178]);
  for (const r of result) {
    assert.equal(r.gains-r.losses,r.after-r.before);
    assert.ok(r.after<=r.anyAfter && r.anyAfter<=r.n);
  }
  const subset = [...users];
  const i = users.findIndex(r=>r.citations.length>40);
  for (const change of [
    r=>r.indexed--,
    r=>r.episodes.reverse(),
    r=>r.hybrid.reverse(),
    r=>r.supporting.pop(),
    r=>r.citations[1]=r.citations[0],
    r=>[r.citations[0],r.citations[1]]=[r.citations[1],r.citations[0]],
    r=>[r.citations[39],r.citations[40]]=[r.citations[40],r.citations[39]],
  ]) {
    subset[i]=structuredClone(users[i]);
    change(subset[i]);
    assert.throws(()=>compareIndexing(before,opening,subset));
  }
  assert.throws(()=>compareIndexing(before,opening,users.slice(1)));
});

test("discussion rankings change citations only within the recorded comparison scope",async ()=>{
  const {compareDiscussions}=await import("../experiments/memory-bench/compare-discussions.mjs");
  const changes=load("discussions");
  const {scores,remaining}=compareDiscussions(changes);
  assert.deepEqual(remaining,[
    {index:"opening",complete:377,overBudget:6,later:53,missingMessage:29,missingSession:5},
    {index:"expanded",complete:371,overBudget:6,later:67,missingMessage:24,missingSession:2},
  ]);
  const overall=scores.filter(r=>r.group==="overall");
  assert.deepEqual(overall.filter(r=>r.k===5).map(r=>[r.before,r.after,r.gains,r.losses]),[
    [375,377,2,0],[367,371,4,0],
  ]);
  assert.deepEqual(overall.filter(r=>r.k===1).map(r=>[r.gains,r.losses]),[[10,1],[10,1]]);
  for (const mutate of [
    rows=>rows.push(rows[0]),
    rows=>rows[0].id="unknown",
    rows=>rows[0].opening[1]=rows[0].opening[0],
    rows=>rows[0].expanded[0][0]++,
  ]) {
    const bad=structuredClone(changes);
    mutate(bad);
    assert.throws(()=>compareDiscussions(bad));
  }
  assert.throws(()=>compareDiscussions(changes,load("events").slice(1),load("users")));
  assert.throws(()=>compareDiscussions(changes,load("events"),load("users")));
});

test("reranker timings require paired measurements across both splits and indexes",async()=>{
  const {summarizeBatches}=await import("../experiments/memory-bench/compare-batches.mjs");
  const rows=load("rerank-batches");
  const summary=summarizeBatches(rows);
  assert.deepEqual(summary.map(r=>[r.mode,r.n,r.median,r.p95]),[
    ["serial",120,138.23,162.49],["parallel",120,47.19,51.4],
  ]);
  for(const change of [
    r=>r.pop(),r=>r[1]=r[0],r=>r[7].parallel[1]=-1,
    r=>r[8].serial.pop(),r=>r[9].pairs[0]=r[9].pairs[1],
  ]){
    const copy=structuredClone(rows);
    change(copy);
    assert.throws(()=>summarizeBatches(copy));
  }
});

test("single citations distinguish conversation hits from supporting message hits",async()=>{
  const {compareSessions,remainingSessions}=await import("../experiments/memory-bench/compare-sessions.mjs");
  for (const [index,five,ten] of [
    ["opening",[436,427,436,9,0,268],[454,444,452,8,0]],
    ["expanded",[437,433,438,5,0,267],[455,449,454,6,1]],
  ]) {
    const rows=load(index+"-sessions");
    const scores=compareSessions(index,rows);
    assert.deepEqual(remainingSessions(index,rows),{
      index,complete:five[2],overBudget:3,byTen:13,otherCandidate:9,missing:index==="opening"?9:7,
    });
    const overall=scores.filter(r=>r.group==="overall");
    for(const [k,expected] of [[5,five],[10,ten]]) {
      const session=overall.find(r=>r.k===k && r.unit==="session");
      const message=overall.find(r=>r.k===k && r.unit==="message");
      const {plain,before,after,gains,losses}=session;
      assert.deepEqual([plain,before,after,gains,losses],expected.slice(0,5));
      assert.deepEqual([message.before,message.after,message.gains,message.losses],[five[5],five[5],0,0]);
    }
    for(const change of [
      r=>r.pop(),r=>r[0]=r[1],r=>r[0].turns.pop(),r=>r[0].turns[0]=-1,
      r=>r[0].previous[1]=0,r=>r[0].current.reverse(),r=>r[0].current[1]=r[0].turns.length,
    ]) {
      const bad=structuredClone(rows);
      change(bad);
      assert.throws(()=>compareSessions(index,bad));
    }
    assert.throws(()=>compareSessions(index,rows,[]));
    assert.throws(()=>compareSessions(index,rows,load("users")));
  }
});

test("stdio timings use the same opening questions and include five evidence reads",async()=>{
  const {summarizeSearch}=await import("../experiments/memory-bench/compare-batches.mjs");
  const rows=load("stdio-search");
  const {summary,doubled}=summarizeSearch(rows);
  assert.equal(doubled,57);
  const shared=summarizeSearch(load("stdio-shared"));
  assert.equal(shared.doubled,42);
  assert.deepEqual(shared.summary.map(r=>[r.totalMedian,r.totalP95]),[[172.86,199.42],[72.83,116.42]]);
  assert.deepEqual(summary.map(r=>[r.mode,r.n,r.median,r.p95,r.totalMedian,r.totalP95]),[
    ["serial",60,157.15,177.37,160.13,180.92],["parallel",60,62.59,69.36,66.08,72.94],
  ]);
  for (const mutate of [r=>r.pop(),r=>r[0]=r[1],r=>r[2].hits--,r=>r[3].parallel.reverse()]) {
    const bad=structuredClone(rows);
    mutate(bad);
    assert.throws(()=>summarizeSearch(bad));
  }
});

test("wide search preserves the plain prefix and accounts for every reranked citation",async()=>{
  const {compareWide}=await import("../experiments/memory-bench/compare-wide.mjs");
  for (const [index,before] of [["opening",461],["expanded",463]]) {
    const rows=load("wide-"+index);
    const {scores,ceiling}=compareWide(index,rows);
    const overall=scores.filter(s=>s.group==="overall" && s.unit==="session");
    const twenty=overall.find(s=>s.k===20 && !s.rerank);
    assert.deepEqual([twenty.before,twenty.after,twenty.losses],[before,465,0]);
    assert.equal(ceiling,462);
    assert.ok(overall.every(s=>s.ndcgBefore>0 && s.ndcgBefore<=1 && s.ndcgAfter>0 && s.ndcgAfter<=1));
    const plainTen=overall.find(s=>s.k===10 && !s.rerank);
    assert.equal(plainTen.ndcgBefore,plainTen.ndcgAfter);
    assert.equal(overall.find(s=>s.k===40 && !s.rerank).after,index==="opening"?468:470);
    const messages=scores.find(s=>s.group==="overall" && s.unit==="message" && s.k===20);
    assert.deepEqual([messages.gains,messages.losses],index==="opening"?[2,0]:[0,0]);
    const five=overall.find(s=>s.k===5 && !s.rerank);
    assert.equal(five.before,five.after);
    for(const change of [
      a=>a.pop(),a=>a[0]=a[1],a=>a[0].standard.reverse(),a=>a[0].wide.reverse(),
      a=>a[0].order[1]=0,a=>a[0].order.pop(),a=>a[0].wide[11]=a[0].wide[10],
      a=>a[0].wide[12][1]=-1,
      a=>a[0].wide.find(([s])=>s===a[0].standard[11][0])[1]++,
      a=>[a[0].order[1],a[0].order[25]]=[a[0].order[25],a[0].order[1]],
    ]) {
      const bad=structuredClone(rows);
      change(bad);
      assert.throws(()=>compareWide(index,bad));
    }
  }
});

test("large archive comparisons check both warm configurations and every query",async()=>{
  const {scaleTimes}=await import("../experiments/memory-bench/compare-wide.mjs");
  const rows=load("wide-scale");
  assert.deepEqual(scaleTimes(rows).map(s=>[s.key,s.n]),[["track",24],["topic",24],["ceramic",24]]);
  for(const change of [r=>r.pop(),r=>r[3]=r[0],r=>r[2].ms[0]=0,r=>r[6].hits[1]--]) {
    const bad=structuredClone(rows);
    change(bad);
    assert.throws(()=>scaleTimes(bad));
  }
});

test("scoring openings changes only wide ordering and audits both timing arms",async()=>{
  const {compareOpenings,openingTimes}=await import("../experiments/memory-bench/compare-wide.mjs");
  for (const [index,after,reserved] of [["opening",440,2],["expanded",442,1]]) {
    const orders=load("openings-"+index);
    const rows=load("wide-"+index).map((row,i)=>({...row,order:orders[i].order}));
    const {scores}=compareOpenings(index,orders,rows);
    const five=scores.filter(s=>s.k===5 && s.unit==="session");
    const all=five.find(s=>s.group==="overall");
    assert.deepEqual([all.after,all.gains,all.losses],[after,4,0]);
    assert.equal(five.find(s=>s.group==="reserved").gains,reserved);
    rows[0].wide[1][1]++;
    assert.throws(()=>compareOpenings(index,orders,rows));
    for (const mutate of [a=>a.pop(),a=>a[1]=a[0],a=>a[0].order[2]=0,
      a=>[a[0].order[0],a[0].order[1]]=[a[0].order[1],a[0].order[0]]]) {
      const bad=structuredClone(orders);
      mutate(bad);
      assert.throws(()=>compareOpenings(index,bad));
    }
  }
  const times=load("openings-times");
  assert.equal(openingTimes(times).n,32);
  for (const mutate of [a=>a.pop(),a=>a[0].ms[1]=0,a=>a[3].hits[0][1][1]++]) {
    const bad=structuredClone(times);
    mutate(bad);
    assert.throws(()=>openingTimes(bad));
  }
});

test("topic similarity measures gains and losses against the previous opening order",async()=>{
  const {compareSimilarity,similarityTimes}=await import("../experiments/memory-bench/compare-wide.mjs");
  for (const [index,before,gains,losses] of [["opening",440,7,1],["expanded",442,4,0]]) {
    const orders=load("similarity-"+index);
    const {scores}=compareSimilarity(index,orders);
    const sessions=scores.filter(s=>s.group==="overall" && s.unit==="session");
    const five=sessions.find(s=>s.k===5);
    assert.deepEqual([five.before,five.gains,five.losses],[before,gains,losses]);
    const forty=sessions.find(s=>s.k===40);
    assert.deepEqual([forty.gains,forty.losses],[0,0]);
    assert.throws(()=>compareSimilarity(index,orders,load("wide-"+index)));
    orders[0].order[1]=orders[0].order[0];
    assert.throws(()=>compareSimilarity(index,orders));
  }
  const timings=load("similarity-times");
  assert.equal(similarityTimes(timings).n,32);
  timings[2].hits[1][0][1]++;
  assert.throws(()=>similarityTimes(timings));
});

test("the wider event pool admits at most one batch of later candidates in the first ten",async()=>{
  const {comparePool,poolTimes}=await import("../experiments/memory-bench/compare-wide.mjs");
  for (const index of ["opening","expanded"]) {
    const rows=load("pool-"+index);
    const {scores}=comparePool(index,rows);
    const sessions=scores.filter(r=>r.unit==="session" && r.group==="overall");
    const counts=sessions.map(r=>r.after);
    assert.deepEqual(counts,index==="expanded"?[447,465,468,470]:[446,459,468,468]);
    assert.ok(sessions.every(r=>r.losses===0));
    assert.ok(rows.some(r=>r.order.slice(0,10).some(j=>j>=20)));
    const sample=rows.find(r=>r.order.length>=25);
    const late=[15,16,17,18,19,20];
    sample.order=[0,...late,...sample.order.filter(i=>i!==0 && !late.includes(i))];
    assert.throws(()=>comparePool(index,rows));
  }
  const times=load("pool-times");
  assert.equal(poolTimes(times).n,32);
  times[1].hits[0][1][1]++;
  assert.throws(()=>poolTimes(times));
});

test("cleaned session targets round up fractional hits without rounding 467 up to 468",async()=>{
  const {comparePool,sessionTargets}=await import("../experiments/memory-bench/compare-wide.mjs");
  const {scores}=comparePool("expanded",load("pool-expanded"));
  const rows=sessionTargets(scores);
  assert.deepEqual(rows.map(r=>[r.metric,r.measured,r.target]),[
    ["all5",447,462],["any5",464,470],["all10",465,467],["any10",468,470],["ndcg10",0.96303,0.9847],
  ]);
});

test("recent action ranking preserves the first five and separates development gains from reserved results",async()=>{
  const {compareActions}=await import("../experiments/memory-bench/compare-wide.mjs");
  for (const index of ["opening","expanded"]) {
    const rows=load("actions-"+index);
    const {scores}=compareActions(index,rows);
    const ten=scores.filter(r=>r.unit==="session" && r.k===10);
    const gain=index==="expanded"?2:3;
    assert.deepEqual(ten.map(r=>[r.group,r.gains,r.losses]),[
      ["overall",gain,0],["dev",gain,0],["reserved",0,0],
    ]);
    const sample=rows.find(r=>r.order.length>=5);
    const order=sample.order;
    [order[3],order[4]]=[order[4],order[3]];
    assert.throws(()=>compareActions(index,rows));
  }
});

test("count ranking changes only the order within the first ten",async()=>{
  const {compareCounts}=await import("../experiments/memory-bench/compare-wide.mjs");
  for (const index of ["opening","expanded"]) {
    const rows=load("counts-"+index);
    const {scores}=compareCounts(index,rows);
    const five=scores.filter(r=>r.unit==="session" && r.k===5);
    const reserved=index==="expanded"?2:1;
    assert.deepEqual(five.map(r=>[r.group,r.gains,r.losses]),[
      ["overall",2+reserved,0],["dev",2,0],["reserved",reserved,0],
    ]);
    assert.ok(scores.filter(r=>r.k>=10).every(r=>r.gains===0 && r.losses===0 && r.anyBefore===r.anyAfter));
    const {order}=rows.find(r=>r.order.length>12);
    [order[2],order[3]]=[order[3],order[2]];
    assert.throws(()=>compareCounts(index,rows));
    [order[2],order[3]]=[order[3],order[2]];
    [order[10],order[11]]=[order[11],order[10]];
    assert.throws(()=>compareCounts(index,rows));
  }
});

test("LoCoMo scores fractional recall, first relevance and standard logarithmic discounts",async()=>{
  const {locomoMetrics}=await import("../experiments/memory-bench/compare-blend.mjs");
  assert.deepEqual(locomoMetrics([1],[1]),[1,1,1,1,1]);
  assert.deepEqual(locomoMetrics([1],[2]),[0,0,0,0,0]);
  const [first,three,five,mrr,ndcg]=locomoMetrics([1,2],[7,1,6,2]);
  assert.deepEqual([first,three,five,mrr],[0,0.5,1,0.5]);
  assert.ok(Math.abs(ndcg-(1/Math.log2(3)+1/Math.log2(5))/(1+1/Math.log2(3)))<1e-10);
  assert.throws(()=>locomoMetrics([1,2],[1,1,2]));
  assert.throws(()=>locomoMetrics([],[]));
});

test("blend replays keep a complete citation permutation and preserve the new lead during reranking",async()=>{
  const {compareBlend}=await import("../experiments/memory-bench/compare-wide.mjs");
  const {compareLocomo}=await import("../experiments/memory-bench/compare-blend.mjs");
  const locomo=load("locomo");
  const first=compareLocomo(locomo).find(r=>r.group==="overall" && r.metric==="hit1");
  assert.equal(first.wide,70.07);
  assert.ok(first.gains>first.losses && first.losses>0);
  locomo[0].order[1]=locomo[0].order[0];
  assert.throws(()=>compareLocomo(locomo));
  for (const index of ["opening","expanded"]) {
    const rows=load("blend-"+index);
    const scores=compareBlend(index,rows);
    const leads=scores.filter(r=>r.group==="overall" && r.k===1 && r.unit==="session");
    assert.equal(leads.length,2);
    assert.equal(leads[0].anyAfter,leads[1].anyAfter);
    assert.ok(rows.some(r=>r.mixed[0]!==0));
    const {order}=rows.find(r=>r.order.length>1);
    [order[0],order[1]]=[order[1],order[0]];
    assert.throws(()=>compareBlend(index,rows));
  }
});

test("adjacent coverage can only replace complete rankings once for a known question",async()=>{
  const {applyOrders}=await import("../experiments/memory-bench/compare-adjacent.mjs");
  const records=[{index:0,q:1,gold:[1],wide:[1,2],order:[0,1]}];
  const change={index:0,q:1,order:[1,0]};
  assert.deepEqual(applyOrders(records,[change]),[{...records[0],order:[1,0]}]);
  assert.deepEqual(records[0].order,[0,1]);
  for (const changes of [[change,change],[{...change,q:2}],[{...change,gold:[2]}],
    [{...change,order:[1,1]}],[{...change,order:[1]}],[{...change,order:[0,1]}]]) {
    assert.throws(()=>applyOrders(records,changes));
  }
});

test("adjacent scoring measures both splits against the previous blend and checks paired timings",async()=>{
  const {applyOrders,adjacentTimes}=await import("../experiments/memory-bench/compare-adjacent.mjs");
  const {compareLocomo}=await import("../experiments/memory-bench/compare-blend.mjs");
  const {compareBlend}=await import("../experiments/memory-bench/compare-wide.mjs");
  const rows=applyOrders(load("locomo"),load("adjacent-locomo"));
  const scores=compareLocomo(rows,true);
  const hits=scores.filter(r=>r.metric==="hit1");
  assert.equal(hits[0].blend,74.92);
  assert.deepEqual(hits.map(r=>r.n),[1978,1154,824]);
  assert.ok(hits.every(r=>r.gains>r.losses && r.losses>0));
  rows[0]={...rows[0],gold:[99]};
  assert.throws(()=>compareLocomo(rows,true));
  for (const index of ["opening","expanded"]) {
    const prior=load("blend-"+index);
    const updated=applyOrders(prior,load("adjacent-"+index));
    const before=compareBlend(index,prior);
    const after=compareBlend(index,updated,null,true);
    assert.deepEqual(after.map(r=>[r.before,r.anyBefore,r.ndcgBefore]),
      before.map(r=>[r.after,r.anyAfter,r.ndcgAfter]));
    assert.ok(after.some(r=>r.group==="reserved"));
  }
  const times=load("adjacent-times");
  assert.deepEqual(adjacentTimes(times).map(r=>r.n),[28,28,28]);
  times[0].hits[0]=0;
  assert.throws(()=>adjacentTimes(times));
});

test("search timings pair identical scale responses and every LoCoMo question in alternating order",async()=>{
  const {conversationTimes,reuseTimes}=await import("../experiments/memory-bench/compare-reuse.mjs");
  const scale=load("reuse-times");
  assert.deepEqual(reuseTimes(scale).map(r=>r.n),Array(6).fill(28));
  const repeated=load("reuse-repeat");
  assert.deepEqual(repeated.map(r=>r.digest),scale.map(r=>r.digest));
  assert.equal(reuseTimes(repeated).length,6);
  const last=scale.at(-1);
  last.digest=last.digest.replace(/^./,c=>c==="a"?"b":"a");
  assert.throws(()=>reuseTimes(scale));
  const conversations=load("reuse-locomo");
  assert.deepEqual(conversationTimes(conversations).map(r=>r.n),[1978,989,989]);
  assert.equal(conversationTimes(load("reuse-fresh"))[0].n,1978);
  conversations[0].ms[1]=0;
  assert.throws(()=>conversationTimes(conversations));
  assert.throws(()=>conversationTimes(conversations.slice(1)));
});

test("parallel scan comparisons preserve response identity across execution orders",async()=>{
  const {scanTimes}=await import("../experiments/memory-bench/compare-scans.mjs");
  const {conversationTimes}=await import("../experiments/memory-bench/compare-reuse.mjs");
  const original=load("scans"),reverse=load("scans-reversed");
  assert.equal(conversationTimes(load("scans-locomo"))[0].n,1978);
  assert.deepEqual(original.map(r=>r.digest),reverse.map(r=>r.digest));
  assert.deepEqual(scanTimes(original).map(r=>r.n),Array(8).fill(28));
  assert.equal(scanTimes(reverse,true).length,8);
  assert.throws(()=>scanTimes(reverse));
  original.at(-1).digest=original[0].digest;
  assert.throws(()=>scanTimes(original));
});

test("timeline records can only move conversations between the first two groups of five",async()=>{
  const {timelineOrder}=await import("../experiments/memory-bench/compare-timeline.mjs");
  const before=[2,1,0,3,4,6,5,7,8,9,10];
  assert.deepEqual(timelineOrder(before,[2,1,0,6,7]),[2,1,0,6,7,3,4,5,8,9,10]);
  for (const invalid of [[1,0,3,4,5],[2,1,0,3,10],[2,0,1,3,6],[2,1,0,3,3],
    [2,1,0,3,4],[2,1,0,3]]) assert.throws(()=>timelineOrder(before,invalid));
});

test("timeline comparisons keep top-ten evidence and measure both indexes and modes",async()=>{
  const {compareTimeline}=await import("../experiments/memory-bench/compare-timeline.mjs");
  for (const mode of ["wide","blend"]) for (const index of ["opening","expanded"]) {
    const {changed,ceiling,scores}=compareTimeline(mode,index);
    const expected={
      "wide-opening":[14,450,466],"wide-expanded":[14,452,465],
      "blend-opening":[16,448,465],"blend-expanded":[13,451,466],
    };
    assert.equal(ceiling,index==="opening" ? 459 : 464);
    for (const r of scores) {
      assert.equal(r.n,{overall:470,dev:237,reserved:233}[r.group]);
      if (r.k===10) {
        assert.equal(r.gains+r.losses,0);
        assert.equal(r.anyBefore,r.anyAfter);
      }
      if (r.unit==="session" && r.k===5 && r.group==="overall") {
        assert.deepEqual([changed,r.after,r.anyAfter],expected[mode+"-"+index]);
        assert.equal(r.losses,0);
        assert.ok(r.after<=ceiling && r.ndcgAfter>r.ndcgBefore);
      }
    }
  }
});

test("count message records preserve earlier citations and all five original session choices",async()=>{
  const {selectMessages}=await import("../experiments/memory-bench/compare-count-messages.mjs");
  const before=[[1,0],[2,0],[3,0],[1,2],[4,0],[4,1],[5,0],[6,0],[7,0],[8,0],[9,0]];
  assert.deepEqual(selectMessages(before,[5,6]),[
    ...before.slice(0,3),before[5],before[6],before[3],before[4],...before.slice(7),
  ]);
  for (const slots of [[2,5],[3,4],[6,7],[5,5],[6,5],[5,10],[5],[5,6.5]]) {
    assert.throws(()=>selectMessages(before,slots));
  }
});

test("count comparisons check changed and unchanged questions on both indexes",async()=>{
  const {compareCountMessages}=await import("../experiments/memory-bench/compare-count-messages.mjs");
  const changes=load("count-messages");
  const {scores,coverage}=compareCountMessages(changes);
  assert.deepEqual(coverage.map(r=>[r.changed,r.sessionsBefore,r.sessionsAfter]),[[64,418,423],[61,421,425]]);
  assert.deepEqual(scores.filter(r=>r.group==="overall" && r.k===5).map(r=>[r.before,r.after,r.gains,r.losses]),
    [[377,381,6,2],[371,378,9,2]]);
  for (const r of scores) if (r.k!==5) assert.equal(r.gains+r.losses,0);
  assert.throws(()=>compareCountMessages([...changes,changes[0]]));
  assert.throws(()=>compareCountMessages([{...changes[0],index:"other"}]));
  assert.throws(()=>compareCountMessages(changes,load("events")));
});

test("deeper message records cannot replace a full scoring window or drop a short list",async()=>{
  const {expandMessages}=await import("../experiments/memory-bench/compare-deep-messages.mjs");
  const before=Array.from({length:42},(_,i)=>[i,0]);
  const tail=[[1,1],[1,2]];
  assert.deepEqual(expandMessages(before,{keep:40,tail}),before.slice(0,40).concat(tail));
  assert.throws(()=>expandMessages(before,{keep:39,tail}));
  assert.throws(()=>expandMessages(before,{keep:40,tail:before.slice(40)}));
  assert.throws(()=>expandMessages(before.slice(0,19),{keep:15,tail}));
  assert.throws(()=>expandMessages(before,{keep:43,tail}));
});

test("the deeper replay compares both caps within the same fifty-message limit",async()=>{
  const {compareDeepMessages}=await import("../experiments/memory-bench/compare-deep-messages.mjs");
  const changes=load("deep-messages");
  const {scores,stats}=compareDeepMessages(changes);
  assert.deepEqual(stats.map(r=>[r.changed,r.reads,r.short]),[[376,23036,5],[455,23433,1]]);
  const totals=scores.filter(r=>r.group==="overall");
  assert.deepEqual(totals.filter(r=>r.k===50).map(r=>[r.n,r.before,r.after,r.gains,r.losses]),
    [[470,435,441,6,0],[470,444,456,15,3]]);
  for (const r of totals.filter(r=>r.k<50)) {
    assert.equal(r.gains+r.losses,0);
    assert.equal(r.anyBefore,r.anyAfter);
  }
  assert.throws(()=>compareDeepMessages([...changes,changes[0]]));
  assert.throws(()=>compareDeepMessages([{...changes[0],index:"other"}]));
  assert.throws(()=>compareDeepMessages(changes,load("events")));
});

test("personal tail records preserve length and reject changes to the first forty",async()=>{
  const {replaceTail}=await import("../experiments/memory-bench/compare-personal-tail.mjs");
  const before=Array.from({length:42},(_,i)=>[i,0]);
  const tail=[[5,1],[6,1]];
  assert.deepEqual(replaceTail(before,tail),before.slice(0,40).concat(tail));
  for (const bad of [[],[tail[0]],before.slice(40),[before[0],tail[1]],[tail[0],tail[0]]]) {
    assert.throws(()=>replaceTail(before,bad));
  }
});

test("personal history compares later pages on both complete sets of histories",async()=>{
  const {comparePersonalTail}=await import("../experiments/memory-bench/compare-personal-tail.mjs");
  const changes=load("personal-tail");
  const {stats,scores}=comparePersonalTail(changes);
  assert.deepEqual(stats.map(r=>[r.changed,r.membership,r.reads]),[[263,205,23036],[296,284,23433]]);
  const overall=scores.filter(r=>r.group==="overall" && r.k===50);
  assert.deepEqual(overall.map(r=>[r.n,r.before,r.after,r.gains,r.losses]),
    [[470,441,441,0,0],[470,456,460,4,0]]);
  assert.throws(()=>comparePersonalTail([...changes,changes[0]]));
  assert.throws(()=>comparePersonalTail([{...changes[0],id:"unknown"}]));
  assert.throws(()=>comparePersonalTail(changes,load("events")));
});

test("later openings preserve earlier positions and only displace matches at the limit",async()=>{
  const {insertOpenings}=await import("../experiments/memory-bench/compare-later-openings.mjs");
  const before=Array.from({length:42},(_,i)=>[i,1]);
  const extra=[3,0];
  const tail=[extra,...before.slice(40)];
  assert.deepEqual(insertOpenings(before,tail),before.slice(0,40).concat(tail));
  for (const bad of [[],[extra],[extra,...tail],before.slice(40),[...tail].reverse(),[[3,2],...tail]]) {
    assert.throws(()=>insertOpenings(before,bad));
  }
  assert.throws(()=>insertOpenings(before.slice(0,39),[extra]));
});

test("the opening comparison scores every cutoff and checks both full replays",async()=>{
  const {compareOpenings}=await import("../experiments/memory-bench/compare-later-openings.mjs");
  const changes=load("later-openings");
  const {scores,stats,counts}=compareOpenings(changes);
  assert.deepEqual(counts,{added:683,displaced:669,addedSupport:3,displacedSupport:0});
  assert.equal(stats[0].changed,0);
  assert.equal(stats[1].changed,changes.length);
  const expanded=scores.filter(r=>r.group==="overall" && r.change==="expanded");
  assert.deepEqual(expanded.map(r=>r.k),[40,41,42,43,44,45,46,47,48,49,50]);
  assert.deepEqual([expanded[0].gains,expanded[0].losses],[0,0]);
  assert.ok(expanded.some(r=>r.losses>0));
  const last=expanded.at(-1);
  assert.deepEqual([last.n,last.before,last.after,last.gains,last.losses],[470,460,463,3,0]);
  assert.throws(()=>compareOpenings([{...changes[0],index:"opening"}]));
  assert.throws(()=>compareOpenings(changes,load("events")));
});

test("amount reordering and timeline insertions have distinct constraints",async()=>{
  const {applyDetail}=await import("../experiments/memory-bench/compare-history-details.mjs");
  const before=Array.from({length:42},(_,i)=>[i,1]);
  const amount={index:"opening",rule:"amount"};
  const timeline={index:"expanded",rule:"timeline"};
  const added=[[1,2],...before.slice(40)];
  assert.deepEqual(applyDetail(before,added,timeline),before.slice(0,40).concat(added));
  assert.throws(()=>applyDetail(before,added,amount));
  assert.throws(()=>applyDetail(before,added,{...timeline,index:"opening"}));
  assert.throws(()=>applyDetail(before,[[3,0],...added],timeline));
  assert.throws(()=>applyDetail(before,[[1,3],...added],timeline));
  const reversed=before.slice(40).reverse();
  assert.deepEqual(applyDetail(before,reversed,amount),before.slice(0,40).concat(reversed));
  assert.throws(()=>applyDetail(before,reversed,timeline));
});

test("money and timeline effects reconcile with all prior rankings",async()=>{
  const {compareHistoryDetails}=await import("../experiments/memory-bench/compare-history-details.mjs");
  const changes=load("history-details");
  const {scores,effects,stats}=compareHistoryDetails(changes);
  assert.equal(stats.reduce((n,r)=>n+r.changed,0),changes.length);
  const totals=scores.filter(r=>r.group==="overall" && r.k===50);
  assert.deepEqual(totals.map(r=>[r.n,r.before,r.after,r.gains,r.losses]),
    [[470,441,442,1,0],[470,463,465,2,0]]);
  for (const total of totals) {
    const parts=effects.filter(r=>r.index===total.change);
    for (const field of ["gains","losses"]) {
      assert.equal(total[field],parts.reduce((n,r)=>n+r[field],0));
    }
  }
  assert.throws(()=>compareHistoryDetails([...changes,changes[0]]));
  assert.throws(()=>compareHistoryDetails(changes,load("events")));
});

test("the five-message ceiling accounts for fixed slots and missing conversations",async()=>{
  const {fitsFive}=await import("../experiments/memory-bench/compare-durations.mjs");
  const citations=[[0,0],[1,0],[2,0],[3,0],[3,1],[4,0],[5,0],[5,1],[6,0],[7,0]];
  const row={citations,supporting:[[4,0],[5,0]]};
  assert.equal(fitsFive(row,5),false);
  assert.equal(fitsFive(row,10),true);
  assert.equal(fitsFive(row,10,true),false);
  assert.equal(fitsFive({...row,supporting:[[1,0],[4,0]]},10,true),true);
  assert.equal(fitsFive({...row,supporting:[[3,1],[4,0]]},10,true),true);
  assert.equal(fitsFive({...row,supporting:citations.slice(0,6)},10),false);
  assert.equal(fitsFive({...row,supporting:[[8,0]]},10),false);
});

test("duration comparisons preserve the first three and all ten across both caps and indexes",async()=>{
  const {compareDurations}=await import("../experiments/memory-bench/compare-durations.mjs");
  const changes=load("durations");
  const results=compareDurations(changes);
  assert.deepEqual(results.map(r=>r.cap),[5,12]);
  for (const {scores,bounds,coverage} of results) {
    const totals=scores.filter(r=>r.group==="overall");
    assert.deepEqual(totals.filter(r=>r.k===5).map(r=>[r.n,r.before,r.after,r.gains,r.losses]),
      [[470,381,384,3,0],[470,378,382,4,0]]);
    assert.ok(totals.filter(r=>r.k!==5).every(r=>r.gains+r.losses===0 && r.anyBefore===r.anyAfter));
    assert.deepEqual(bounds.map(r=>[r.complete,r.protectedTen,r.ten,r.twenty,r.forty,r.tooMany]),
      [[384,395,410,424,427,6],[382,399,407,420,431,6]]);
    assert.ok(coverage.every(r=>r.sessionsAfter>=r.sessionsBefore));
  }
  assert.throws(()=>compareDurations([...changes,changes[0]]));
  assert.throws(()=>compareDurations([{...changes[0],cap:1}]));
  assert.throws(()=>compareDurations(changes,[]));
});

test("preference promotions may replace a session but cannot reach past forty",async()=>{
  const {promoteMessages,selectMessages}=await import("../experiments/memory-bench/compare-count-messages.mjs");
  const before=Array.from({length:45},(_,i)=>[i,0]);
  const after=promoteMessages(before,[3,39],40);
  assert.deepEqual(after,[...before.slice(0,4),before[39],...before.slice(4,39),...before.slice(40)]);
  assert.throws(()=>selectMessages(before,[3,6]));
  for (const slots of [[3,40],[4,3],[2,7],[3,4],[6,6],[4,6.2],[3]]) {
    assert.throws(()=>promoteMessages(before,slots,40));
  }
  assert.throws(()=>promoteMessages(before.slice(0,8),[4,8],40));
});

test("preference replays verify both caps, every citation and promotion depth",async()=>{
  const {comparePreferences}=await import("../experiments/memory-bench/compare-preferences.mjs");
  const changes=load("preferences");
  const results=comparePreferences(changes);
  assert.deepEqual(results.map(r=>r.cap),[5,12]);
  for (const {scores,promotions,coverage} of results) {
    const totals=scores.filter(r=>r.group==="overall");
    assert.deepEqual(totals.filter(r=>r.k===5).map(r=>[r.n,r.before,r.after,r.gains,r.losses]),
      [[470,384,386,2,0],[470,382,385,3,0]]);
    assert.ok(totals.filter(r=>r.k===3 || r.k>=40).every(r=>r.gains+r.losses===0 && r.anyBefore===r.anyAfter));
    assert.deepEqual(promotions.map(r=>r.originalRanks),[[7,21],[6,7,8,11,14]]);
    assert.deepEqual(coverage.map(r=>r.changed),[2,3]);
    assert.ok(promotions.every(r=>r.sessionLosses===0));
  }
  const replays=results.flatMap(r=>[...r.rankings.values()].map(rows=>[...rows.values()]));
  const bad=structuredClone(replays);
  bad[3][0].citations.reverse();
  assert.throws(()=>comparePreferences(changes,...bad));
  assert.throws(()=>comparePreferences([...changes,changes[0]]));
  assert.throws(()=>comparePreferences([{...changes[0],cap:3}]));
  assert.throws(()=>comparePreferences(changes,[]));
});

test("count asides only substitute duplicate citations with previously absent openings",async()=>{
  const {selectAsides}=await import("../experiments/memory-bench/compare-asides.mjs");
  const before=[[0,1],[1,2],[2,0],[0,0],[2,2],[2,1],[3,0],[4,1],[5,0],[1,0],[6,0]];
  const expected=[0,1,2,6,8,3,4,5,7,9,10].map(i=>before[i]);
  assert.deepEqual(selectAsides(before,[6,8]),expected);
  for (const slots of [[3,5],[3,7],[6,9],[8,10]]) assert.throws(()=>selectAsides(before,slots));
  const unique=before.with(3,[9,1]).with(4,[9,0]);
  assert.throws(()=>selectAsides(unique,[4,6]));
});

test("five-slot limits distinguish a protected prefix from a missing candidate",async()=>{
  const {firstFeasiblePlan}=await import("../experiments/memory-bench/compare-asides.mjs");
  const citations=Array.from({length:50},(_,i)=>[i,0]);
  const plan=(...sessions)=>firstFeasiblePlan({citations,supporting:sessions.map(i=>[i,0])});
  assert.equal(plan(1,4),"complete");
  assert.equal(plan(1,6,39),"keepThree");
  assert.equal(plan(5,6,7,8),"keepOne");
  assert.equal(plan(5,6,7,8,9),"replaceFirst");
  assert.equal(plan(40,49),"beyondForty");
  assert.equal(plan(50),"missing");
  assert.equal(plan(0,1,2,3,4,50),"tooMany");
});

test("personal counts preserve evidence and expose remaining five-result limits",async()=>{
  const {compareAsides}=await import("../experiments/memory-bench/compare-asides.mjs");
  const changes=load("asides");
  const results=compareAsides(changes);
  assert.deepEqual(results.map(r=>r.cap),[5,12]);
  for (const {scores,plans,coverage,details} of results) {
    const totals=scores.filter(r=>r.group==="overall");
    assert.deepEqual(totals.filter(r=>r.k===5).map(r=>[r.n,r.before,r.after,r.gains,r.losses]),
      [[470,386,386,0,0],[470,385,388,3,0]]);
    assert.ok(totals.every(r=>r.losses===0));
    assert.ok(totals.filter(r=>r.k===3 || r.k>=10).every(r=>r.gains===0 && r.anyBefore===r.anyAfter));
    assert.deepEqual(coverage.map(r=>[r.changed,r.sessionsAfter]),[[17,426],[22,431]]);
    assert.deepEqual(details.map(r=>[r.added,r.gained,r.lost]),[[17,1,0],[23,5,0]]);
    assert.deepEqual(plans.map(r=>[r.complete,r.keepThree,r.keepOne,r.replaceFirst,r.tooMany]),
      [[386,34,4,3,6],[388,30,9,4,6]]);
    for (const {index,...counts} of plans) assert.equal(Object.values(counts).reduce((a,b)=>a+b),470,index);
  }
  assert.throws(()=>compareAsides(changes,[]));
  assert.throws(()=>compareAsides([{...changes[0],cap:11}]));
});

test("quantity swaps stay within fifty, keep the first hit and respect conversation constraints",async()=>{
  const {swapQuantities}=await import("../experiments/memory-bench/compare-quantities.mjs");
  const before=Array.from({length:51},(_,i)=>[i,1]);
  before[49]=[1,0];
  before[6]=[1,2];
  before[7]=[2,3];
  const swap=(kind,swaps)=>swapQuantities(before,{kind,swaps});
  assert.deepEqual(swap("amount",[[1,49],[2,7]]),before.with(1,before[49]).with(49,before[1]).with(2,before[7]).with(7,before[2]));
  assert.deepEqual(swap("age",[[3,49]]),before.with(3,before[49]).with(49,before[3]));
  for (const bad of [[],[[0,5]],[[3,50]],[[4,4]],[[3,7],[4,7]],[[3,6],[4,49]],[[3,7],[3,9]],[[3,6.5]]]) {
    assert.throws(()=>swap("age",bad));
  }
  assert.throws(()=>swap("amount",[[2,49]]));
  assert.throws(()=>swap("age",[[1,49]]));
  assert.throws(()=>swap("other",[[3,7]]));
  before[1]=[1,0];
  assert.throws(()=>swap("amount",[[1,6]]));
});

test("fifty-citation quantities check every cutoff and both indexing budgets",async()=>{
  const {compareQuantities}=await import("../experiments/memory-bench/compare-quantities.mjs");
  const changes=load("quantities");
  const results=compareQuantities(changes);
  assert.deepEqual(results.map(r=>r.cap),[5,12]);
  for (const {cap,scores,details,coverage} of results) {
    const totals=scores.filter(r=>r.group==="overall");
    assert.deepEqual(totals.filter(r=>r.k===5).map(r=>[r.n,r.before,r.after,r.gains,r.losses]),
      [[470,386,387,1,0],[470,388,cap===5?392:394,cap===5?4:6,0]]);
    assert.ok(totals.filter(r=>r.k===1 || r.k===50).every(r=>r.gains+r.losses===0 && r.anyBefore===r.anyAfter));
    assert.ok(details.every(r=>r.worseCutoffs===0 && r.supportingOut===0));
    assert.ok(coverage.every(r=>r.ndcgAfter>=r.ndcgBefore));
  }
  // The same questions and user-only embeddings expose a transfer loss.
  const control=results[1].rankings.get("expanded");
  const direct=load("longmemeval-passages");
  assert.equal(direct.length,470);
  assert.equal(new Set(direct.map(r=>r.id)).size,470);
  for (const [k,gains,losses] of [[5,6,112],[10,7,62]]) {
    let won=0,lost=0;
    for (const row of direct) {
      const prior=control.get(row.id);
      assert.deepEqual(row.supporting,prior.supporting);
      assert.equal(new Set(row.citations.map(String)).size,10);
      const complete=r=>metrics(r.supporting.map(String),r.citations.map(String),k).all;
      const change=complete(row)-complete(prior);
      won+=Number(change>0);
      lost+=Number(change<0);
    }
    assert.deepEqual([won,lost],[gains,losses]);
  }
  assert.throws(()=>compareQuantities(changes,[]));
  assert.throws(()=>compareQuantities([{...changes[0],cap:7}]));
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
  const {publishedMetrics,compareTargets}=await import("../experiments/memory-bench/compare-convomem.mjs");
  const rows=load("convomem-published");
  const scores=publishedMetrics(rows,"reported");
  const results=compareTargets(rows);
  assert.equal(results.filter(r=>r.met).length,38);
  assert.equal(results.filter(r=>r.met && r.best===100).length,6);
  const group="ConvoMem 525 retrieval";
  const reference=load("studies").find(r=>r.group===group);
  assert.deepEqual(scores,reference.scores);
  assert.equal(goals().filter(r=>r.group===group).length,52);
});

test("passage retrieval preserves both ConvoMem denominators and paired changes",async()=>{
  const {scoreMessages}=await import("../experiments/memory-bench/compare-convomem.mjs");
  for (const [sample,n,count,gains,losses] of [
    ["published",387,440,[17,8],[5,0]],["second",378,436,[22,9],[6,2]],
  ]) {
    const rows=load("convomem-"+sample);
    assert.equal(rows.length,n);
    assert.equal(rows.reduce((s,r)=>s+r.gold.length,0),count);
    assert.equal(rows.filter(r=>r.reported).length,sample==="published"?n:0);
    for (const key of ["hybrid","reranked","direct"]) {
      assert.ok(rows.every(r=>r[key].length<=10));
      scoreMessages(rows,key,10);
    }
    for (const [i,k] of [5,10].entries()) {
      const delta=rows.map(r=>metrics(r.gold,r.direct,k).all-metrics(r.gold,r.reranked,k).all);
      assert.equal(delta.filter(d=>d===1).length,gains[i]);
      assert.equal(delta.filter(d=>d===-1).length,losses[i]);
    }
  }
});

test("passage ranking reports gains, losses and the shortest label-preserving prefixes",async()=>{
  const {compareRanking}=await import("../experiments/memory-bench/compare-passage-ranking.mjs");
  const updates=load("passage-ranking");
  const rows=compareRanking(updates);
  assert.deepEqual(rows.map(r=>r.sample),["published","second","third","longmemeval"]);
  assert.deepEqual(rows.map(({counts})=>counts.slice(-2).map(c=>
    [c.n,c.gains,c.losses,Math.round(c.after.allEvidenceRecall*c.n)])),[
    [[387,16,2,376],[387,8,0,386]],
    [[378,21,1,369],[378,7,0,377]],
    [[414,24,0,403],[414,11,0,412]],
    [[470,85,11,362],[470,63,9,411]],
  ]);
  const {targets,prefixes}=rows[0];
  assert.deepEqual(prefixes,{found:439,needed:579,returned:3865});
  assert.equal(targets.length,52);
  assert.equal(targets.filter(r=>r.met).length,42);
  assert.ok(targets.filter(r=>!r.met).every(r=>r.metric.includes("precision")));
  assert.throws(()=>compareRanking(updates.slice(1)));
  assert.throws(()=>compareRanking(updates,[[]]));
  const [sample,index,order]=updates[0];
  assert.throws(()=>compareRanking(updates.with(0,[sample,index,order.with(1,order[0])])));
});

test("brief passage results separate short page precision from coverage at the same depth",async()=>{
  const {compareBrief}=await import("../experiments/memory-bench/compare-brief.mjs");
  const updates=load("brief");
  const rows=compareBrief(updates);
  assert.deepEqual(rows.map(r=>r.n),[387,378,414,390]);
  assert.deepEqual(rows[0].targets.map(t=>t.results.filter(x=>x.met).length),[42,49,42]);
  const categories=rows.flatMap(r=>r.categories);
  const total=(key,group=categories)=>group.reduce((sum,r)=>sum+r[key],0);
  assert.deepEqual([total("gainedFirst"),total("lostFirst"),total("deferred")],[74,20,45]);
  assert.equal(total("deferred",categories.filter(r=>r.category==="changing")),36);
  const scores=(r,key,k)=>r.counts.find(s=>s.key===key && s.k===k);
  assert.deepEqual(rows.map(r=>["direct","brief"].map(key=>scores(r,key,1).hits)),
    [[333,346],[325,341],[355,370],[333,343]]);
  assert.deepEqual(rows.map(r=>{
    const first=scores(r,"brief",10);
    const full=scores(r,"continued",10);
    assert.equal(full.losses+full.gains,0);
    assert.equal(full.returned,scores(r,"direct",10).returned);
    assert.ok(first.precisionMicro>full.precisionMicro);
    return [first.returned,first.complete,first.losses,full.complete];
  }),[[1030,379,7,386],[1171,365,12,377],[1136,400,12,412],[1133,370,14,384]]);
  const [name,id,n,ids]=updates[0];
  for (const bad of [[name,id,0,ids],[name,id,ids.length+1,ids],[name,id,n,ids.with(0,ids[1])]]) {
    assert.throws(()=>compareBrief(updates.with(0,bad)));
  }
  assert.throws(()=>compareBrief(updates.slice(1)));
  assert.throws(()=>compareBrief(updates,[[]]));
});

test("brief updates distinguish changing facts from losses on single-message questions",async()=>{
  const {compareUpdates}=await import("../experiments/memory-bench/compare-brief-updates.mjs");
  const updates=load("brief-updates");
  const samples=compareUpdates(updates);
  assert.deepEqual(samples.map(r=>r.n),[387,378,414,390,395]);
  assert.deepEqual(samples[0].targets.map(t=>t.results.filter(x=>x.met).length),[49,52,42,43]);
  const count=(r,key)=>r.counts.find(c=>c.key===key && c.k===10);
  assert.deepEqual(samples.map(r=>{
    const first=count(r,"brief");
    const full=count(r,"continued");
    assert.equal(full.gains+full.losses,0);
    assert.ok(first.precisionMicro>count(r,"prior").precisionMicro);
    return [first.hits,first.complete,first.gains,first.losses,first.returned];
  }),[[387,386,7,0,716],[370,368,8,5,797],[401,399,8,9,800],[374,370,6,6,794],[384,377,7,5,737]]);
  assert.equal(samples[4].unique.n,394);
  assert.equal(count(samples[4].unique,"brief").losses,4);
  const changes=samples.map(r=>r.categories.find(c=>c.category==="changing"));
  assert.deepEqual(["gains","losses"].map(k=>changes.reduce((n,c)=>n+c[k],0)),[32,3]);
  assert.equal(samples.reduce((n,s)=>n+s.floor.returned,0),4978);
  const [sample,index,n,ids]=updates[0];
  assert.throws(()=>compareUpdates(updates.with(0,[sample,index,n,ids.with(1,ids[0])])));
  assert.throws(()=>compareUpdates(updates.with(0,[sample,index,0,ids])));
  assert.throws(()=>compareUpdates(updates.slice(1)));
  assert.throws(()=>compareUpdates(updates,[[]]));
});

test("contextual scoring only moves a permutation of the plain blend prefix",async()=>{
  const {contextualOrder,scoreContextual,contextualTimes}=await import("../experiments/memory-bench/compare-contextual.mjs");
  const before=Array.from({length:14},(_,i)=>13-i);
  const positions=Array.from({length:10},(_,i)=>9-i);
  assert.deepEqual(contextualOrder(before,positions),[4,5,6,7,8,9,10,11,12,13,3,2,1,0]);
  assert.deepEqual(contextualOrder([1,0],[1,0]),[0,1]);
  for (const bad of [positions.slice(1),positions.with(1,9),positions.with(0,10)]) {
    assert.throws(()=>contextualOrder(before,bad));
  }
  const updates=load("contextual-locomo");
  assert.throws(()=>scoreContextual(updates.slice(1)));
  assert.throws(()=>scoreContextual(updates.with(0,updates[1])));
  const times=load("contextual-times");
  assert.deepEqual(contextualTimes(times).map(t=>t.n),[28,28,28]);
  assert.throws(()=>contextualTimes(times.slice(1)));
});

test("contextual rankings distinguish first-hit gains from complete conversation coverage",async()=>{
  const {scoreContextual}=await import("../experiments/memory-bench/compare-contextual.mjs");
  const {locomo,transfer}=scoreContextual();
  assert.deepEqual(locomo.filter(r=>r.metric==="hit1").map(r=>[r.n,r.plain,r.contextual,r.gains,r.losses]),
    [[1978,76.34,79.07,85,31],[1154,77.73,79.98,43,17],[824,74.39,77.79,42,14]]);
  assert.equal(locomo.filter(r=>r.group==="overall" && r.contextual>=r.target).length,0);
  const sessions=transfer.filter(r=>r.group==="overall" && r.unit==="session");
  assert.deepEqual(sessions.filter(r=>r.k===5).map(r=>[r.before,r.after,r.gains,r.losses]),
    [[437,443,8,2],[450,443,3,10],[436,443,7,0],[448,443,4,9]]);
  assert.ok(sessions.filter(r=>!r.rerank && r.k===10).every(r=>r.gains+r.losses===0));
  const changed=load("contextual-expanded");
  assert.throws(()=>scoreContextual(undefined,changed.with(0,changed[1])));
  assert.throws(()=>scoreContextual(undefined,undefined,undefined,[[]]));
});

test("timed contextual hits require a correct result inside the time budget",async()=>{
  const {timedHits}=await import("../experiments/memory-bench/compare-contextual.mjs");
  const pairs=load("contextual-pairs");
  assert.deepEqual(timedHits(pairs).map(r=>[r.n,r.hits,r.within50,r.within100]),
    [[216,169,169,169],[216,173,138,173]]);
  assert.throws(()=>timedHits(pairs.slice(1)));
  const bad=structuredClone(pairs);
  bad[4].ids[1][0]=-1;
  assert.throws(()=>timedHits(bad));
});

test("full D-ACR retrieval scores stay separate from session hits and turn counts",()=>{
  const rows=load("dacr");
  assert.equal(rows.length,10);
  const targets=goals().filter(g=>g.group.endsWith(" D-ACR"));
  assert.equal(targets.length,24);
  for (const dataset of ["LoCoMo","LongMemEval"]) {
    const part=rows.filter(r=>r.dataset===dataset);
    assert.equal(new Set(part.map(r=>r.name)).size,5);
    for (const {scores,coverage} of part) {
      assert.equal(Object.keys(scores).length,12);
      assert.equal(Object.keys(coverage).length,4);
      assert.ok(Object.values(scores).every(v=>Number.isInteger(v) && v>=0 && v<=100));
      assert.ok(Object.values(coverage).every(v=>Number.isInteger(v) && v>0));
    }
    const best=targets.find(g=>g.group===dataset+" D-ACR" && g.metric==="hit1");
    assert.deepEqual(best.names,["D-ACR"]);
    assert.equal(best.goal,dataset==="LoCoMo"?77.5:92.5);
  }
});

test("balanced contextual timings preserve each version's measured ranking across worker counts",async()=>{
  const {timedHits}=await import("../experiments/memory-bench/compare-contextual.mjs");
  const serial=load("balanced-pairs-0"),parallel=load("balanced-pairs-3");
  assert.deepEqual(serial.map(r=>r.ids),parallel.map(r=>r.ids));
  const counts=pairs=>timedHits(pairs,true).map(r=>[r.n,r.hits,r.within50,r.within100]);
  assert.deepEqual(counts(serial),[[216,173,0,173],[216,173,7,173]]);
  assert.deepEqual(counts(parallel),[[216,173,134,173],[216,173,173,173]]);
  const changed=parallel.find(r=>r.ids[0].some((v,i)=>v!==r.ids[1][i]));
  changed.ids.reverse();
  assert.throws(()=>counts(parallel));
});

test("balanced contextual scoring accounts for swapped first hits and lost opening coverage",async()=>{
  const {scoreBalanced}=await import("../experiments/memory-bench/compare-contextual.mjs");
  const {locomo,transfer}=scoreBalanced();
  assert.deepEqual(locomo.filter(r=>r.metric==="hit1").map(r=>[r.n,r.balanced,r.gains,r.losses]),
    [[1978,79.07,1,1],[1154,79.98,0,0],[824,77.79,1,1]]);
  assert.equal(locomo.filter(r=>r.group==="overall" && r.balanced>=r.target).length,0);
  const sessions=transfer.filter(r=>r.group==="overall" && r.unit==="session");
  assert.deepEqual(sessions.filter(r=>r.k===5).map(r=>[r.index,r.before,r.after,r.gains,r.losses]),
    [["expanded",443,443,0,0],["opening",443,442,0,1]]);
  assert.ok(sessions.filter(r=>r.k===10).every(r=>r.gains+r.losses===0));
  assert.throws(()=>scoreBalanced([[]]));
});

test("citation windows count covered messages separately from matching results",async()=>{
  const {windowMetrics}=await import("../experiments/memory-bench/compare-windows.mjs");
  const row={hits:[[1,0,10],[2,9,10],[3,4,10]],gold:[[1,0],[1,1],[2,6],[4,0]]};
  assert.deepEqual(windowMetrics(row,0,3),{hit:1,recall:0.25,precision:1/3,turns:3});
  assert.deepEqual(windowMetrics(row,3,3),{hit:1,recall:0.75,precision:2/3,turns:15});
  assert.deepEqual(windowMetrics({...row,gold:null},12,3),{hit:0,recall:0,precision:0,turns:30});
});

test("the exact-message replay preserves question eligibility, conversation ranks and budget limits",async()=>{
  const {scoreWindows,windowBounds,windowTimes}=await import("../experiments/memory-bench/compare-windows.mjs");
  const rows=load("windows"),scores=scoreWindows(rows);
  const top=scores.filter(r=>r.radius===12 && r.k===1);
  assert.deepEqual(top.map(r=>[r.group,r.n,r.hits,r.hit]),[
    ["full",1986,1543,77.69],["resolved",1973,1543,78.21],["first six",1157,912,78.82],["last four",829,631,76.12],
  ]);
  assert.equal(top[0].hitTarget,77.5);
  assert.equal(top[0].recall,72.01);
  assert.deepEqual(scores.filter(r=>r.group==="full" && r.k===1).map(r=>r.hits),[849,1175,1393,1429,1521,1543]);
  assert.deepEqual(windowBounds(rows).map(r=>[r.precisionCeiling,r.currentSessionsHitCeiling]),
    [[99.35,78.55],[40.67,90.89],[25.2,94.06]]);
  assert.deepEqual(windowTimes().map(r=>[r.n,r.calls]),[[217,1],[217,1],[217,1],[217,6]]);
  assert.throws(()=>windowTimes(load("window-times").slice(1)));
  assert.throws(()=>scoreWindows(rows.with(1,rows[0])));
  const broken=structuredClone(rows[0]);
  broken.hits.reverse();
  assert.throws(()=>scoreWindows(rows.with(0,broken)));
  rows[0].hits[0][1]=rows[0].hits[0][2];
  assert.throws(()=>scoreWindows(rows));
});

test("distinct evidence bounds count each annotated message at most once even inside a shared session",async()=>{
  const {distinctBounds,nearest}=await import("../experiments/memory-bench/compare-focus.mjs");
  assert.deepEqual(distinctBounds([{gold:[[1,2],[1,3]]},{gold:null}]),[50,33.33,20]);
  assert.deepEqual(nearest([-2,-1,1,2],3),[-1,1,-2]);
  assert.deepEqual(nearest([1,2,3],2),[1,2]);
});

test("focused LoCoMo excerpts preserve anchors and compare identical message counts",async()=>{
  const {compareFocus,distinctBounds,focusTimes}=await import("../experiments/memory-bench/compare-focus.mjs");
  assert.deepEqual(distinctBounds(),[99.35,43.15,27.3]);
  const rows=load("focus-locomo");
  const results=compareFocus(rows);
  assert.equal(results.length,27);
  assert.ok(results.every(r=>r.turns[0]===r.turns[1] && r.any[1]<=r.any[2]));
  assert.deepEqual(results.filter(r=>r.budget===2 && r.k===1).map(r=>[r.n,...r.any,r.gains,r.losses]),
    [[1986,1195,1362,1543,191,24],[1157,709,805,912,112,16],[829,486,557,631,79,8]]);
  const full=results.find(r=>r.group==="overall" && r.budget===12 && r.k===5);
  assert.deepEqual(full.all,[1634,1655,1665]);
  assert.deepEqual(full.precision,[20.49,20.8,20.89]);
  assert.throws(()=>compareFocus(rows.with(0,rows[1])));
  rows[0].hits[0][2][1]=rows[0].hits[0][2][0];
  assert.throws(()=>compareFocus(rows));
  assert.deepEqual(focusTimes().map(t=>t.n),[217,217,217,217]);
  assert.throws(()=>focusTimes(load("focus-times").slice(1)));
});

test("LongMemEval focus reporting keeps truncation and reserved losses visible",async()=>{
  const {transferFocus}=await import("../experiments/memory-bench/compare-focus.mjs");
  const rows=load("focus-expanded");
  const scores=transferFocus(rows);
  const top=scores.find(r=>r.group==="reserved" && r.k===1);
  assert.deepEqual(top.all,[61,60,74]);
  const five=scores.find(r=>r.group==="overall" && r.k===5);
  assert.deepEqual(five.all,[324,338,448]);
  assert.deepEqual(five.truncated,[11,17,24]);
  assert.deepEqual([five.completeGains,five.completeLosses],[28,14]);
  rows[0].hits[0][3][0]=0;
  assert.throws(()=>transferFocus(rows));
});

test("Hebb Mind distinguishes session hits from fractional recall on matching questions",async()=>{
  const {compareHebb}=await import("../experiments/memory-bench/compare-hebb.mjs");
  const support=load("hebb-support");
  const matrix=load("hebb");
  assert.equal(new Set(matrix.map(r=>r.config)).size,7);
  assert.ok(matrix.every(r=>/^[a-f0-9]{64}$/.test(r.sha256)));
  assert.deepEqual(compareHebb().filter(r=>r.group==="overall").map(r=>[r.metric,r.hebb,r.tbrain,r.gains,r.losses,r.met]),
    [["hit10",95.7533,97.8261,61,20,false],["recall10",91.6697,94.9125,154,37,false]]);
  assert.throws(()=>compareHebb(support.slice(1)));
  assert.throws(()=>compareHebb(support.with(0,support[1])));
  assert.throws(()=>compareHebb(support.with(0,[0,0,100])));
  assert.throws(()=>compareHebb(support.with(0,[0,0,1-support[0][2]])));
});

test("single-result timings require matching full rankings and valid scoring counts",async()=>{
  const {leaderTimes}=await import("../experiments/memory-bench/compare-contextual.mjs");
  const samples=load("combined-times");
  const results=leaderTimes(samples);
  assert.ok(results.every(r=>r.n===216 && r.zero+r.one+r.two===216));
  assert.equal(results[0].hits,results[1].hits);
  assert.ok(results[1].zero>0 && results[2].one>0 && results[2].two>0);
  assert.throws(()=>leaderTimes(samples.slice(1)));
  for (const invalid of [{calls:[1,2,2]},{ids:[0,0,0]},{ms:[1,0,1]}]) {
    assert.throws(()=>leaderTimes(samples.with(0,{...samples[0],...invalid})));
  }
});

test("combined views report first-hit swaps, five-result coverage and unchanged top-ten sets",async()=>{
  const {scoreCombined}=await import("../experiments/memory-bench/compare-contextual.mjs");
  const {locomo,transfer}=scoreCombined();
  assert.deepEqual(locomo.filter(r=>r.metric==="hit1").map(r=>[r.n,r.combined,r.gains,r.losses]),
    [[1978,79.42,28,21],[1154,80.16,14,12],[824,78.4,14,9]]);
  assert.equal(locomo.filter(r=>r.group==="overall" && r.combined>=r.target).length,0);
  const overall=transfer.filter(r=>r.group==="overall");
  assert.deepEqual(overall.filter(r=>r.unit==="session" && r.k===5).map(r=>[r.index,r.before,r.after,r.gains,r.losses]),
    [["expanded",443,445,2,0],["opening",442,443,2,1]]);
  assert.ok(overall.filter(r=>r.k===10).every(r=>r.gains+r.losses===0));
  assert.throws(()=>scoreCombined([[]]));
});

test("deep blend changes only a complete permutation of ranks six through twenty",async()=>{
  const {depthOrder}=await import("../experiments/memory-bench/compare-depth.mjs");
  const prior=Array.from({length:23},(_,i)=>22-i);
  const positions=Array.from({length:15},(_,i)=>19-i);
  assert.deepEqual(depthOrder(prior,positions),[...prior.slice(0,5),...prior.slice(5,20).reverse(),...prior.slice(20)]);
  assert.deepEqual(depthOrder(prior.slice(0,4),[]),prior.slice(0,4));
  assert.deepEqual(depthOrder(prior.slice(0,7),[6,5]),[22,21,20,19,18,16,17]);
  for (const invalid of [positions.slice(1),positions.with(0,4),positions.with(1,20),positions.with(1,19)]) {
    assert.throws(()=>depthOrder(prior,invalid));
  }
});

test("MemORAI keeps QA, session and turn recall separate across backbone sizes",()=>{
  const rows=load("memorai");
  assert.equal(new Set(rows.map(r=>r.group+"/"+r.name)).size,64);
  assert.equal(rows.length,64);
  assert.equal(rows.flatMap(r=>Object.values(r.scores)).length,312);
  const targets=goals().filter(r=>r.group.startsWith("MemORAI "));
  assert.equal(targets.length,26);
  const goal=(group,key)=>targets.find(r=>r.group==="MemORAI "+group && r.metric===key).goal;
  assert.equal(goal("LoCoMo-10 sessions","recall10"),96.14);
  assert.equal(goal("LoCoMo-10 turns","recall10"),87.065);
  assert.equal(goal("LongMemEval-S sessions","recall10"),99.27);
  assert.equal(goal("LoCoMo-10 QA","gpt4oJudge"),80.11);
});

test("MemPalace counts match the published totals before restricting the evidence labels",async()=>{
  const {palaceCounts}=await import("../experiments/memory-bench/compare-depth.mjs");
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

test("deep blend separates complete coverage from lost first-ten hits across datasets",async()=>{
  const {scoreDepth}=await import("../experiments/memory-bench/compare-depth.mjs");
  const {locomo,transfer,misses}=scoreDepth();
  const previous=locomo.filter(r=>r.reference==="combined" && r.metric==="hit10");
  assert.deepEqual(previous.map(r=>[r.n,r.gains,r.losses]),[[1978,13,8],[1154,8,1],[824,5,7]]);
  assert.deepEqual(misses.map(r=>[r.misses,r.foundBy20,r.absent]),[[38,30,0],[19,13,0],[19,17,0]]);
  const hebb=locomo.filter(r=>r.group==="overall" && r.reference==="hebb");
  assert.equal(hebb.find(r=>r.metric==="hit10").met,true);
  assert.equal(hebb.find(r=>r.metric==="recall10").met,false);
  const sessions=transfer.filter(r=>r.group==="overall" && r.unit==="session" && r.k===10);
  assert.deepEqual(sessions.map(r=>[r.index,r.before,r.after,r.gains,r.losses,r.anyBefore,r.anyAfter]),
    [["expanded",458,460,2,0,469,468],["opening",453,456,4,1,467,466]]);
  assert.ok(transfer.filter(r=>r.k!==10).every(r=>r.gains+r.losses===0));
  assert.throws(()=>scoreDepth([[]]));
});

test("repeated matches preserve the prefix and meet the strict MemPalace miss budget by one",async()=>{
  const {scoreDepth,depthTimes}=await import("../experiments/memory-bench/compare-depth.mjs");
  const {locomo,transfer,histories,categories}=scoreDepth([],true);
  assert.deepEqual(histories.filter(r=>r.losses>r.gains).map(r=>r.index),[2]);
  assert.deepEqual(categories.map(r=>[r.gains,r.losses]),[[5,2],[3,1],[1,1],[0,0],[1,1]]);
  const complete=locomo.filter(r=>r.reference==="deep" && r.metric==="all10");
  assert.deepEqual(complete.map(r=>[r.n,r.gains,r.losses]),[[1978,10,5],[1154,4,2],[824,6,3]]);
  const metric=(ref,key)=>locomo.find(r=>r.group==="overall" && r.reference===ref && r.metric===key);
  const palace=metric("hybrid","all10");
  assert.deepEqual([palace.misses,palace.allowed,palace.withinBudget],[150,151,true]);
  assert.equal(metric("hebb","hit10").misses,36);
  assert.equal(metric("hebb","all10").withinBudget,false);
  assert.equal(metric("hebb","recall10").met,false);
  assert.ok(transfer.every(r=>r.gains+r.losses===0 && r.anyBefore===r.anyAfter));
  const times=load("repeated-times");
  assert.deepEqual(depthTimes(times,true).map(r=>[r.reader,r.n]),[["deep",216],["repeated",216]]);
  assert.throws(()=>depthTimes(times.with(0,{...times[0],ids:times[0].ids.map(a=>a.toReversed())}),true));
  assert.throws(()=>scoreDepth([[],[],[]],true));
});

test("both deep readers must reuse the shortlist and reproduce the scale responses",async()=>{
  const {scaleTimes}=await import("../experiments/memory-bench/compare-prefix.mjs");
  const samples=load("repeated-scale");
  const check=rows=>scaleTimes(rows,false,true);
  assert.deepEqual(check(samples).map(r=>[r.total.n,r.followUp.avoided]),[[28,0],[28,0],[28,0]]);
  assert.throws(()=>check(samples.with(0,{...samples[0],ranked:[1,0]})));
  assert.throws(()=>check(samples.map(r=>({...r,digest:"a".repeat(64)}))));
});

test("timed ten-result searches must reproduce both complete top tens",async()=>{
  const {depthTimes}=await import("../experiments/memory-bench/compare-depth.mjs");
  const samples=load("depth-times");
  assert.deepEqual(depthTimes(samples).map(r=>[r.reader,r.n]),[["combined",216],["deep",216]]);
  assert.throws(()=>depthTimes(samples.slice(1)));
  for (const invalid of [{q:-1},{ms:[1,NaN]},{ids:samples[0].ids.map(list=>list.toReversed())}]) {
    assert.throws(()=>depthTimes(samples.with(0,{...samples[0],...invalid})));
  }
});

test("overlapping pages require full ranked evidence, valid timing and matched sample order",async()=>{
  const {pageTimes}=await import("../experiments/memory-bench/compare-pages.mjs");
  const samples=load("overlap-pages");
  const serial=load("overlap-serial");
  assert.deepEqual(serial.map(r=>r.ids),samples.map(r=>r.ids));
  for (const rows of [samples,serial]) {
    const overall=pageTimes(rows).filter(r=>r.group==="overall");
    assert.deepEqual(overall.map(r=>[r.pages,r.n]),[[1,82],[2,82],[4,82]]);
    assert.ok(overall.every(r=>r.newEmbeddings===r.n && r.newPasses===3*r.n));
    assert.ok(overall.slice(1).every(r=>r.oldPasses>r.newPasses));
  }
  assert.throws(()=>pageTimes(samples.slice(1)));
  const row=samples[0];
  for (const change of [{ids:row.ids.slice(0,-1)},{ms:[0,1]},{passes:[3,4]},{embeddings:[0,1]},{first:1}]) {
    assert.throws(()=>pageTimes(samples.with(0,{...row,...change})));
  }
});

test("agent probes keep judgment, costs, and citation coverage separate",async()=>{
  const {probeSummary,tokens}=await import("../experiments/memory-bench/probe-bench.mjs");
  assert.deepEqual([2,6,10,14,18].map(tokens),[0,2,2,4,4]);
  const targets=goals().filter(r=>r.group==="Agent Memory Bench conv-26");
  assert.deepEqual(targets.map(r=>r.goal),[78.8,96.45,19.15,22.15,106,0.138]);
  assert.equal(load("agent-probes").length,6);
  const rows=load("probe-results");
  assert.deepEqual(probeSummary(rows).map(r=>[r.name,r.any,r.all,r.missing]),[
    ["passages",72,60,2],["brief",67,56,2],["blend",54,41,2],["deep",55,41,2],
  ]);
  assert.deepEqual(probeSummary(rows).map(r=>[r.timely,r.fit,r.prefix]),[
    [60,77,42],[56,77,35],[40,77,35],[0,77,36],
  ]);
  assert.throws(()=>probeSummary(rows.slice(1)));
  const row=rows[0];
  const hit=row.passages;
  for (const change of [{ms:-1},{ids:["D999:1"]},{ids:[hit.ids[0],hit.ids[0]]},{chars:hit.chars+1}]) {
    assert.throws(()=>probeSummary(rows.with(0,{...row,passages:{...hit,...change}})));
  }
});

test("named speaker replays require all questions, complete permutations and matched probe pages",async()=>{
  const {namedSummary,namedProbes}=await import("../experiments/memory-bench/compare-named.mjs");
  const rows=load("named");
  const summary=namedSummary(rows);
  const overall=summary.filter(r=>r.group==="all");
  assert.ok(overall.every(r=>r.n===1540));
  assert.deepEqual(overall.map(r=>[r.limit,r.before,r.after]).slice(0,3),[
    [1,544,735],[2,576,733],[5,775,903],
  ]);
  const page=overall.find(r=>r.limit==="page");
  assert.deepEqual([page.before,page.after,page.gains,page.losses,page.medianBefore,page.medianAfter],
    [884,898,74,60,483,279]);
  assert.ok(summary.filter(r=>r.limit===10).every(r=>r.gains===0 && r.losses===0));
  assert.throws(()=>namedSummary(rows.slice(1)));
  const first=rows[0];
  for (const invalid of [{category:5},{matches:[0,0]},{chars:[-1]},{current:[0,first.current[1]]},
    {old:[1,Array(10).fill(0)]}]) {
    assert.throws(()=>namedSummary(rows.with(0,{...first,...invalid})));
  }
  const replay=load("named-probes");
  const brief=namedProbes(rows,replay).find(r=>r.name==="brief");
  assert.deepEqual([brief.any,brief.all,brief.missing,brief.tokenMedian],[68,57,2,312]);
  const bad={...replay[0],brief:{...replay[0].brief,ids:[]}};
  assert.throws(()=>namedProbes(rows,replay.with(0,bad)));
});

test("reranked brief replays preserve every citation and reproduce independent probe rankings",async()=>{
  const {rerankedBrief}=await import("../experiments/memory-bench/compare-brief-rerank.mjs");
  const changes=load("brief-rerank");
  const probes=load("brief-rerank-probes");
  const {summary,costs}=rerankedBrief(changes,probes);
  const all=summary.filter(r=>r.group==="all");
  assert.deepEqual(all.map(r=>[r.limit,r.before]),[[1,735],[2,733],[5,903],["page",898],[10,987]]);
  assert.ok(summary.filter(r=>r.limit===10).every(r=>r.gains===0 && r.losses===0));
  const page=all.find(r=>r.limit==="page");
  assert.ok(page.after>page.before && page.losses>0 && page.medianAfter<page.medianBefore);
  const brief=costs.find(r=>r.name==="brief");
  assert.deepEqual([brief.any,brief.all,brief.tokenMedian],[68,57,182]);
  assert.throws(()=>rerankedBrief(changes.slice(1),probes));
  const [index,q,count,order]=changes[0];
  for (const bad of [[-1,q,count,order],[index,q,0,order],[index,q,count,Array(10).fill(1)]]) {
    assert.throws(()=>rerankedBrief(changes.with(0,bad),probes));
  }
  const first=probes[0];
  assert.throws(()=>rerankedBrief(changes,probes.with(0,{...first,brief:{...first.brief,ids:[]}})));
});

test("thread timing comparisons require eight ordered runs with identical citations and lengths",async()=>{
  const {collectTimings,spinSummary}=await import("../experiments/memory-bench/compare-spin.mjs");
  const probes=load("brief-rerank-probes");
  const runs=Array(8).fill(probes);
  assert.deepEqual(spinSummary().map(r=>r.timely),[39,53,41,14,15,41,55,35]);
  const times=collectTimings(runs);
  assert.equal(spinSummary(times).length,8);
  assert.throws(()=>collectTimings(runs.slice(1)));
  assert.throws(()=>collectTimings(runs.with(7,probes.slice(1))));
  const first=probes[0];
  for (const brief of [{ids:first.brief.ids.toReversed()},{chars:0},{ms:0}]) {
    const bad={...first,brief:{...first.brief,...brief}};
    assert.throws(()=>collectTimings(runs.with(4,probes.with(0,bad))));
  }
  assert.throws(()=>spinSummary(times.toReversed()));
  assert.throws(()=>spinSummary(times.with(0,times[0].slice(0,-1))));
});

test("vector transport measurements require matching citations, opposite order and complete timings",async()=>{
  const {vectorSummary}=await import("../experiments/memory-bench/compare-vector.mjs");
  const forward=load("vector-wire"),reverse=load("vector-wire-reversed");
  const stats=vectorSummary(forward,reverse);
  assert.equal(stats.length,2);
  for (const row of stats) {
    assert.equal(row.binaryBytes,3076);
    assert.ok(row.textBytes>5*row.binaryBytes);
  }
  assert.throws(()=>vectorSummary(forward,forward));
  assert.throws(()=>vectorSummary(forward.slice(1),reverse));
  for (const change of [{ids:[]},{bytes:[16211,3075]},{ms:[[1,2],[2,0]]},{ms:[[1,2]]}]) {
    assert.throws(()=>vectorSummary(forward.with(0,{...forward[0],...change}),reverse));
  }
});

test("brief support comparisons preserve first hits, continuation and the independent probe pages",async()=>{
  const {supportSummary}=await import("../experiments/memory-bench/compare-support.mjs");
  const rows=load("brief-support"),probes=load("brief-support-probes");
  const {summary,costs}=supportSummary(rows,probes);
  const overall=summary.filter(r=>r.group==="all");
  for (const r of overall.filter(r=>r.limit===1 || r.limit===10)) {
    assert.equal(r.losses+r.gains,0);
  }
  const page=overall.find(r=>r.limit==="page");
  assert.ok(page.after>page.before && page.losses===0 && page.meanAfter<page.meanBefore);
  assert.equal(costs.find(r=>r.name==="brief").all,57);
  assert.throws(()=>supportSummary(rows.slice(1),probes));
  const [index,q,count,order]=rows[0];
  for (const bad of [[index,q,1,order],[index,q,count,order.toReversed()],[index,q,count,Array(10).fill(order[0])]]) {
    assert.throws(()=>supportSummary(rows.with(0,bad),probes));
  }
  const j=rows.findIndex(([, ,size])=>size>=3);
  const [history,question,size,positions]=rows[j];
  const swapped=positions.with(1,positions[2]).with(2,positions[1]);
  assert.throws(()=>supportSummary(rows.with(j,[history,question,size,swapped]),probes));
  const first=probes[0];
  assert.throws(()=>supportSummary(rows,probes.with(0,{...first,brief:{...first.brief,ids:[]}})));
});

test("wide passage comparisons require the same first pair, complete twenty and independent probe order",async()=>{
  const {widePassages}=await import("../experiments/memory-bench/compare-wide-passages.mjs");
  const rows=load("wide-passages"),probes=load("wide-passage-probes");
  const {summary,costs}=widePassages(rows,probes);
  const all=summary.filter(r=>r.group==="all");
  for (const r of all.filter(r=>[1,2,20].includes(r.limit))) {
    assert.equal(r.gains+r.losses,0);
  }
  const ten=all.find(r=>r.limit===10);
  assert.equal(ten.before,987);
  assert.ok(ten.after>ten.before && ten.losses>0);
  assert.ok(costs.find(r=>r.name==="brief").all>57);
  const [i,q,order,matches,chars,ids]=rows[0];
  for (const bad of [
    [i,q,order.toReversed(),matches,chars,ids],
    [i,q,order.with(19,order[0]),matches,chars,ids],
    [i,q,order,[9],chars,ids],
    [i,q,order,matches,chars.slice(1),ids],
    [i,q,order,matches,chars,Array(10).fill(ids[0])],
  ]) assert.throws(()=>widePassages(rows.with(0,bad),probes));
  const first=probes[0];
  assert.throws(()=>widePassages(rows,probes.with(0,{...first,brief:{...first.brief,ids:[]}})));
});

test("repeat timing compares all pages against the pinned wide order and read sizes",async()=>{
  const {resumeSummary}=await import("../experiments/memory-bench/compare-resume.mjs");
  const a=load("resume"),b=load("resume-reversed");
  const summary=resumeSummary(a,b);
  assert.equal(summary.length,12);
  assert.equal(summary.filter(r=>r.group==="all" && r.n===120).length,6);
  const i=a.findIndex(r=>r.reads[1][0]==="rank");
  const row=a[i];
  for (const patch of [
    {first:1-row.first},{ids:row.ids.toReversed()},{count:row.count+1},
    {ms:row.ms.with(1,[1,NaN])},{reads:row.reads.with(2,["rank",3])},
  ]) assert.throws(()=>resumeSummary(a.with(i,{...row,...patch}),b));
  assert.throws(()=>resumeSummary(a,a));
});

test("user index timings require complete alternating search pairs and stable responses",async()=>{
  const {userIndexSummary}=await import("../experiments/memory-bench/compare-user-index.mjs");
  const rows=load("user-index");
  const summary=userIndexSummary(rows);
  const controls=load("user-index-controls");
  assert.deepEqual(userIndexSummary(controls,true).map(r=>r.key),["assistant","unfiltered"]);
  for (const row of controls) assert.equal(row.digest,rows.find(r=>r.key===row.key).digest);
  assert.throws(()=>userIndexSummary(rows,true));
  assert.equal(summary.length,9);
  assert.ok(summary.every(r=>r.n===36));
  const i=rows.findIndex(r=>r.run===1 && r.key==="blend");
  const row=rows[i];
  for (const invalid of [
    {first:1-row.first},{run:3},{ms:[0,10]},{digest:"a".repeat(64)},{key:"literal"},
  ]) assert.throws(()=>userIndexSummary(rows.with(i,{...row,...invalid})));
  assert.throws(()=>userIndexSummary(rows.slice(1)));
  const warm=rows.map(r=>r.run===-1?{...r,ms:[1e8,1e8]}:r);
  assert.deepEqual(userIndexSummary(warm),summary);
});

test("contextual follow-ups preserve the ranked prefix and avoid redundant database rankings",async()=>{
  const {prefixTimes}=await import("../experiments/memory-bench/compare-prefix.mjs");
  const samples=load("prefix-times");
  assert.deepEqual(prefixTimes(samples).map(r=>[r.limit,r.n,r.avoided]),[[1,216,142],[10,216,216]]);
  assert.throws(()=>prefixTimes(samples.slice(1)));
  for (const invalid of [{ranked:[1,1]},{ids:[0]},{ms:[0,1]},{first:0}]) {
    assert.throws(()=>prefixTimes(samples.with(0,{...samples[0],...invalid})));
  }
});

test("expansion timings verify both reads and every position through twenty",async()=>{
  const {prefixTimes,scaleTimes,balancedTimes}=await import("../experiments/memory-bench/compare-prefix.mjs");
  const samples=load("expansion-times"),large=load("expansion-scale");
  assert.deepEqual(prefixTimes(samples,true).map(r=>[r.limit,r.total.n,r.followUp.avoided]),[[1,216,142],[5,216,216]]);
  for (const invalid of [{initialMs:[0,1]},{ranked:[1,1]},{ids:samples[1].ids.slice(0,5)}])
    assert.throws(()=>prefixTimes(samples.with(1,{...samples[1],...invalid}),true));
  assert.deepEqual(balancedTimes().map(r=>r.total.n),[56,56,56]);
  assert.throws(()=>balancedTimes(large,large));
  const repeat=load("expansion-repeat");
  assert.deepEqual(large.map(r=>r.digest),repeat.map(r=>r.digest));
  for (const run of [large,repeat]) assert.deepEqual(scaleTimes(run).map(r=>r.followUp.avoided),[28,28,28]);
  for (const invalid of [{first:1},{digest:"a".repeat(64)},{ranked:[0,0]},{initialMs:[1]}])
    assert.throws(()=>scaleTimes(large.with(0,{...large[0],...invalid})));
});

test("turn ingestion requires complete indexed archives and 120 attributable searches per run",async()=>{
  const {ingestSummary}=await import("../experiments/memory-bench/compare-ingest.mjs");
  const runs=load("turn-ingest");
  const summary=ingestSummary(runs);
  assert.deepEqual(summary.map(r=>[r.threads,r.runs,r.targetMs]),[[2,5,138],[6,5,138]]);
  for (const r of summary) {
    assert.equal(r.belowTarget,5);
    assert.deepEqual([r.minComplete,r.maxComplete,r.minAny,r.maxAny],[60,60,70,70]);
  }
  assert.throws(()=>ingestSummary(runs.slice(1)));
  const first=runs[0],orders=first.orders;
  for (const bad of [{ms:0},{archiveMs:first.ms+1},{indexed:418},{verified:420},{threads:6},
    {orders:orders.slice(1)},{orders:orders.with(0,orders[0].with(0,"missing"))},
    {orders:orders.with(0,orders[0].with(0,orders[0][1]))}]) {
    assert.throws(()=>ingestSummary(runs.with(0,{...first,...bad})));
  }
});

test("wide reply coverage uses each reader's own later candidates and preserves both leaders",async()=>{
  const {widePassages}=await import("../experiments/memory-bench/compare-wide-passages.mjs");
  const rows=load("reply-orders"),probes=load("reply-probes");
  const {summary,costs}=widePassages(rows,probes,true);
  const all=summary.filter(r=>r.group==="all");
  assert.deepEqual(all.map(r=>[r.limit,r.before,r.after,r.gains,r.losses]),[
    [1,834,834,0,0],[2,783,783,0,0],[5,958,975,24,7],
    ["page",946,950,16,12],[10,1040,1068,41,13],[20,1085,1126,70,29],
  ]);
  assert.equal(costs.find(r=>r.name==="brief").all,62);
  const [i,q,order,extra,chars,ids]=rows[0];
  for (const bad of [
    [i,q,order.toReversed(),extra,chars,ids],
    [i,q,order,[8],chars,ids],
    [i,q,order,extra,chars.slice(1),ids],
    [i,q,order,extra,chars,ids.with(1,ids[0])],
  ]) assert.throws(()=>widePassages(rows.with(0,bad),probes,true));
});

test("wide continuations keep the entire first page and permute the same twenty citations",async()=>{
  const {followups}=await import("../experiments/memory-bench/compare-wide-passages.mjs");
  const rows=load("followups"),probes=load("followup-probes");
  const {summary,costs}=followups(rows,probes);
  assert.deepEqual(summary.filter(r=>r.group==="all").map(r=>[r.limit,r.before,r.after,r.gains,r.losses]),[
    [1,834,834,0,0],[2,783,783,0,0],[5,975,985,13,3],
    ["page",950,950,0,0],[10,1068,1082,16,2],[20,1126,1126,0,0],
  ]);
  assert.equal(costs.find(r=>r.name==="brief").all,62);
  const [index,q,order]=rows[0];
  const count=load("brief-support")[0][2];
  const swapped=order.with(count-1,order[count]).with(count,order[count-1]);
  for (const bad of [[index,q+1,order],[index,q,swapped],[index,q,order.with(19,order[18])]]) {
    assert.throws(()=>followups(rows.with(0,bad),probes));
  }
});

test("shorter named pages retain annotated turns and keep the full replay order",async()=>{
  const {singlePages}=await import("../experiments/memory-bench/compare-wide-passages.mjs");
  const sizes=load("single-pages"),probes=load("single-probes");
  const {summary,costs,shorter,deferredMatches}=singlePages(sizes,probes);
  assert.deepEqual([shorter,deferredMatches],[190,0]);
  const all=summary.filter(r=>r.group==="all");
  assert.ok(all.every(r=>r.gains===0 && r.losses===0));
  const page=all.find(r=>r.limit==="page");
  assert.deepEqual([page.n,page.after,page.medianBefore,page.medianAfter],[1540,950,150,148]);
  const brief=costs.find(r=>r.name==="brief");
  assert.deepEqual([brief.any,brief.all,brief.tokenMedian],[71,62,177]);
  const [history,q]=sizes[0];
  for (const invalid of [[history,q+1,1],[history,q,0],[history,q,3]]) {
    assert.throws(()=>singlePages(sizes.with(0,invalid),probes));
  }
  const prior=load("followup-probes");
  const changed=probes.findIndex((r,i)=>r.brief.ids.length!==prior[i].brief.ids.length);
  assert.notEqual(changed,-1);
  assert.throws(()=>singlePages(sizes,probes.with(changed,prior[changed])));
});

test("paired scoring times cover both orders and count only complete evidence within the deadline",async()=>{
  const {batchTiming}=await import("../experiments/memory-bench/compare-scoring-time.mjs");
  const rows=load("batch-times");
  const summary=batchTiming(rows);
  assert.deepEqual(summary.map(r=>[r.mode,r.faster,r.beforeMedian,r.afterMedian,r.afterP95]),[
    ["brief (2)",116,32.69,30.5,42.95],["hybrid (2)",119,48.72,42.91,52.42],
    ["brief (3)",91,23.64,23.19,30.65],["brief (2)",113,32.78,30.11,43.05],
    ["hybrid (2)",117,48.97,42.81,52.76],["brief (3)",86,23.41,22.88,31.39],
  ]);
  const fast=batchTiming(rows.map(([q,first])=>[q,first,[1,1],[1,1],[1,1]]));
  assert.equal(fast[0].afterTimely,62);
  assert.equal(fast[1].afterTimely,undefined);
  const row=rows[0];
  assert.throws(()=>batchTiming(rows.slice(1)));
  for (const bad of [row.with(0,-1),row.with(1,1),row.slice(0,4),row.with(2,[1]),row.with(4,[1,NaN])]) {
    assert.throws(()=>batchTiming(rows.with(0,bad)));
  }
});

test("paired window timings require the same stored citations and all measured queries",async()=>{
  const {viewTimes}=await import("../experiments/memory-bench/compare-views.mjs");
  for (const file of ["views-0","views-1"]) {
    const rows=load(file);
    const result=viewTimes(rows);
    assert.equal(result.n,216);
    assert.equal(result.hits,213);
    assert.equal(result.faster,result.byParity[0]+result.byParity[1]);
    assert.throws(()=>viewTimes(rows.slice(1)));
    const first=rows[0];
    for (const invalid of [{q:-1},{ms:[0,1]},{ids:first.ids.map(list=>list.toReversed())}]) {
      assert.throws(()=>viewTimes(rows.with(0,{...first,...invalid})));
    }
  }
  const {scaleTimes}=await import("../experiments/memory-bench/compare-prefix.mjs");
  assert.deepEqual(scaleTimes(load("views-scale"),false,true).map(r=>r.total.n),[28,28,28]);
});

test("episode follow-ups balance both timing orders with identical complete results",()=>{
  const rows=load("episode-scope");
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
  ]);
  const fallback=rows.map(r=>({...r,five:r.literal.ids.length ? r.literal : r.five}));
  assert.equal(textSummary(fallback).find(r=>r.name==="five").all,47);
  assert.throws(()=>textSummary(rows.slice(1)));
});
