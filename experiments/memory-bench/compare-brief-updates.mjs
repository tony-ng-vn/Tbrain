import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { briefRows, compare } from "./compare-brief.mjs";
import { compareTargets } from "./compare-convomem.mjs";
import { load } from "./score.mjs";

function summarize(rows) {
  const counts=["prior","brief","priorContinued","continued"].flatMap(key=>
    [1,5,10].map(k=>compare(rows,key,k,key==="continued" || key==="priorContinued"?"priorContinued":"prior")));
  const categories=Array.from(new Set(rows.map(r=>r.category)),category=>{
    const group=rows.filter(r=>r.category===category);
    const delta=r=>Number(r.gold.includes(r.brief[0]))-Number(r.gold.includes(r.prior[0]));
    const {gains,losses}=compare(group,"brief",10,"prior");
    return {category,n:group.length,gains,losses,gainedFirst:group.filter(r=>delta(r)>0).length,
      lostFirst:group.filter(r=>delta(r)<0).length};
  });
  return {n:rows.length,counts,categories};
}

export function compareUpdates(updates=load("brief-updates"),replays=[]) {
  const samples=[...briefRows(),{sample:"fifth",rows:load("convomem-fifth")}];
  assert.ok(!replays.length || replays.length===samples.length);
  let offset=0;
  const result=samples.map(({sample,rows},i)=>{
    const paired=rows.map((row,j)=>{
      const [name,index,count,continued]=updates[offset++];
      assert.equal(name,sample);
      assert.equal(index,row.index);
      assert.ok(Number.isInteger(count) && count>=Math.min(1,row.direct.length) && count<=row.direct.length);
      assert.deepEqual(row.brief,row.continued.slice(0,row.brief.length));
      for (const rank of [row.continued,continued]) {
        assert.equal(rank.length,row.direct.length);
        assert.deepEqual(new Set(rank),new Set(row.direct));
      }
      const current={...row,brief:continued.slice(0,count),continued};
      if (replays.length) assert.deepEqual(replays[i][j],current);
      return {...current,prior:row.brief,priorContinued:row.continued};
    });
    if (replays.length) assert.equal(replays[i].length,rows.length);
    // Counterfactual using the continued ranking, without changing the reader.
    const expanded=paired.map(r=>({...r,two:r.continued.slice(0,Math.max(2,r.brief.length))}));
    const floor=compare(expanded,"two",10,"brief");
    const targets=i===0 ? ["prior","brief","continued","two"].map(key=>({
      key,results:compareTargets(expanded.map(r=>({...r,direct:r[key]}))),
    })) : [];
    // Exact question repeated from an earlier scored persona.
    const unique=sample==="fifth" ? summarize(paired.filter(r=>r.index!==258)) : null;
    return {sample,...summarize(paired),targets,unique,floor};
  });
  assert.equal(offset,updates.length);
  return result;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const replays=process.argv.slice(2).map(path=>readFileSync(path,"utf8").trim().split("\n").map(JSON.parse));
  for (const sample of compareUpdates(undefined,replays)) console.log(JSON.stringify(sample));
}
