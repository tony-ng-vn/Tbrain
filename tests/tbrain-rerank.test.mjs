import test from "node:test";
import assert from "node:assert/strict";
import { cachedScorer, rerankArchive } from "../scripts/lib/archive-rerank.mjs";

test("reuse scores only for the same query and ordered excerpts, evicting old entries and retrying failures", async () => {
  let calls=0;
  const score=cachedScorer(async (_,texts)=>{
    calls++;
    if (calls===1) throw new Error("offline");
    return texts.map(()=>calls);
  },2);
  await assert.rejects(score("A",["X","Y"]));
  assert.deepEqual(await score("A",["X","Y"]),[2,2]);
  assert.deepEqual(await score("A",["X","Y"]),[2,2]);
  assert.deepEqual(await score("A",["Y","X"]),[3,3]);
  assert.deepEqual(await score("B",["X","Y"]),[4,4]);
  assert.deepEqual(await score("A",["X","Y"]),[5,5]);
  assert.deepEqual(await score("A",["X","Z"]),[6,6]);
});

test("reranking respects speaker intent, bounds excerpts and keeps original records", async () => {
  const rows = ["user","assistant","tony"].map((speaker,i)=>({speaker,quote:"z".repeat(750)+i}));
  const tied = async (_,texts)=>{
    assert.ok(texts.every(t=>t.length===700));
    return texts.map(()=>0);
  };
  const personal = await rerankArchive(rows,"my topic","personal",tied);
  assert.equal(personal[0],rows[0]);
  assert.equal(personal[1],rows[2]);
  const advice = await rerankArchive(rows,"your advice","assistant",tied);
  assert.equal(advice[1],rows[1]);
  assert.equal(advice[1].quote.length,751);
  assert.deepEqual(await rerankArchive(rows.slice(0,2),"x","neutral",()=>assert.fail()),rows.slice(0,2));
});

test("deeper personal pages promote event accounts without changing the first ten hits or scoring more passages", async ()=>{
  const rows = Array.from({length:44},(_,i)=>({quote:"Potential activity "+i,speaker:"assistant"}));
  rows[31] = {quote:"I bought a ticket yesterday",speaker:"tony"};
  rows[40] = {quote:"I ran last week",speaker:"user"};
  const scores = async (_,texts)=>{
    assert.deepEqual(texts,rows.slice(0,20).map(r=>r.quote));
    return texts.map(()=>0);
  };
  const result = await rerankArchive(rows,"How many tickets did I buy?","personal",scores);
  assert.deepEqual(result.slice(0,10),rows.slice(0,10));
  assert.ok(result.indexOf(rows[31])<20);
  assert.deepEqual(result.slice(40),rows.slice(40));
  assert.deepEqual(new Set(result),new Set(rows));
  assert.deepEqual(await rerankArchive(rows,"Which did you suggest first?","assistant",scores),rows);
  assert.deepEqual(await rerankArchive(rows,"What happened first?","neutral",scores),rows);
});

test("counts and timelines use vector similarity and user reports after the first hit", async ()=>{
  const rows = [
    {speaker:"user",quote:"The order"},
    {speaker:"user",quote:"Arrival times",distance:null},
    {speaker:"tony",quote:"I went yesterday",distance:0.55},
    {speaker:"user",quote:"Morning delivery",distance:0.40},
    {speaker:"user",quote:"Parking",distance:0.9},
  ];
  const tied = async (_,texts)=>texts.map(()=>0);
  for (const query of ["How many deliveries did I get?","Which arrived first?"]) {
    const ranked = await rerankArchive(rows,query,"personal",tied);
    assert.deepEqual(ranked,[rows[0],rows[3],rows[2],rows[1],rows[4]]);
  }
  assert.deepEqual(await rerankArchive(rows,"Where did I park?","personal",tied),rows);
  assert.deepEqual(await rerankArchive(rows,"What did you suggest first?","assistant",tied),rows);
});
