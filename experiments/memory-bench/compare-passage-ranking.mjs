import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { compareTargets, scoreMessages } from "./compare-convomem.mjs";
import { load } from "./score.mjs";

const samples=["published","second","third","longmemeval"];
const paired=(rows,k)=>{
  let gains=0,losses=0;
  for (const {gold,prior,direct} of rows) {
    const hit=a=>gold.every(i=>a.slice(0,k).includes(i));
    const delta=Number(hit(direct))-Number(hit(prior));
    gains+=Number(delta>0);
    losses+=Number(delta<0);
  }
  const before=scoreMessages(rows,"prior",k);
  const after=scoreMessages(rows,"direct",k);
  return {k,n:rows.length,gains,losses,before,after};
};

// Diagnostic ceiling for micro precision when retaining every retrieved
// label in the same order. Only the scorer can see the last relevant rank.
function shortestPrefixes(rows) {
  let found=0,needed=0,returned=0;
  for (const {gold,direct} of rows) {
    let last=0;
    for (const [i,id] of direct.entries()) if (gold.includes(id)) {
      found++;
      last=i+1;
    }
    needed+=last;
    returned+=direct.length;
  }
  return {found,needed,returned};
}

// The saved update changes only the passage ordering. Check every field of
// live replays, including controls, labels and the original history indices.
export function compareRanking(updates=load("passage-ranking"),replays=[]) {
  assert.ok(!replays.length || replays.length===samples.length);
  let offset=0;
  const result=samples.map((sample,i)=>{
    const long=sample==="longmemeval";
    const original=load(long?"longmemeval-passages":"convomem-"+sample);
    const current=original.map(row=>{
      const [name,id,ranking]=updates[offset++];
      const prior=long ? row.citations : row.direct;
      assert.equal(sample,name);
      assert.equal(id,long?row.id:row.index);
      assert.equal(prior.length,ranking.length);
      if (long) {
        assert.ok(ranking.every(pair=>Array.isArray(pair) && pair.length===2 &&
          pair.every(n=>Number.isSafeInteger(n) && n>=0)));
        return {...row,citations:ranking};
      }
      return {...row,direct:ranking};
    });
    if (replays.length) assert.deepEqual(replays[i],current);
    const rows=current.map((row,j)=>{
      if (!long) return {...row,prior:original[j].direct};
      // Map (session, message) pairs to stable IDs for both rankings.
      const prior=original[j].citations;
      const ids=[...new Set([...row.supporting,...prior,...row.citations].map(String))];
      const encode=p=>ids.indexOf(String(p));
      return {index:row.id,size:ids.length,gold:row.supporting.map(encode),
        prior:prior.map(encode),direct:row.citations.map(encode)};
    });
    return {sample,counts:[1,2,5,10].map(k=>paired(rows,k)),
      prefixes:shortestPrefixes(rows),targets:i===0?compareTargets(current):[]};
  });
  assert.equal(offset,updates.length);
  return result;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const replays=process.argv.slice(2).map(path=>readFileSync(path,"utf8").trim().split("\n").map(JSON.parse));
  for (const {sample,counts,prefixes,targets} of compareRanking(undefined,replays)) {
    console.log(JSON.stringify({sample,prefixes}));
    for (const row of counts) console.log(JSON.stringify({sample,...row}));
    for (const row of targets) console.log(JSON.stringify(row));
  }
}
