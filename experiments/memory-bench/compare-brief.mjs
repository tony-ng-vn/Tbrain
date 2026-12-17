import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { compareTargets, scoreMessages } from "./compare-convomem.mjs";
import { load } from "./score.mjs";

const samples=["published","second","third","fourth"];

export function compare(rows,key,k,baseline="direct") {
  let gains=0,losses=0,returned=0,complete=0,hits=0;
  for (const row of rows) {
    const ids=row[key].slice(0,k);
    const all=a=>row.gold.every(id=>a.includes(id));
    const delta=Number(all(ids))-Number(all(row[baseline].slice(0,k)));
    gains+=Number(delta>0);
    losses+=Number(delta<0);
    returned+=ids.length;
    complete+=Number(all(ids));
    hits+=Number(ids.some(id=>row.gold.includes(id)));
  }
  return {key,k,gains,losses,returned,complete,hits,...scoreMessages(rows,key,k)};
}

// Reuse the last release's controls and labels. Each compact record adds
// only the length of the first page and positions after continuing to ten.
export function briefRows(updates=load("brief"),replays=[]) {
  assert.ok(!replays.length || replays.length===samples.length);
  const previous=load("passage-ranking");
  let offset=0;
  const result=samples.map((sample,i)=>{
    const prior=previous.filter(([name])=>name===sample);
    const controls=load("convomem-"+sample);
    if (sample!=="fourth") assert.equal(prior.length,controls.length);
    const rows=controls.map((row,j)=>{
      const [name,index,count,continued]=updates[offset++];
      assert.equal(name,sample);
      assert.equal(index,row.index);
      if (prior.length) assert.equal(prior[j][1],index);
      const direct=prior.length?prior[j][2]:row.direct;
      assert.ok(Number.isInteger(count) && count>=Math.min(1,direct.length) && count<=direct.length);
      assert.equal(continued.length,direct.length);
      assert.deepEqual(new Set(continued),new Set(direct));
      return {...row,direct,brief:continued.slice(0,count),continued};
    });
    if (replays.length) assert.deepEqual(replays[i],rows);
    return {sample,rows};
  });
  assert.equal(offset,updates.length);
  return result;
}

export function compareBrief(updates,replays) {
  return briefRows(updates,replays).map(({sample,rows},i)=>{
    const counts=["direct","brief","continued"].flatMap(key=>[1,5,10].map(k=>compare(rows,key,k)));
    const targets=i===0 ? ["direct","brief","continued"].map(key=>({
      key,results:compareTargets(rows.map(r=>({...r,direct:r[key]}))),
    })) : [];
    const categories=Array.from(new Set(rows.map(r=>r.category)),category=>{
      const group=rows.filter(r=>r.category===category);
      const first=r=>Number(r.gold.includes(r.brief[0]))-Number(r.gold.includes(r.direct[0]));
      return {category,n:group.length,gainedFirst:group.filter(r=>first(r)>0).length,
        lostFirst:group.filter(r=>first(r)<0).length,deferred:compare(group,"brief",10).losses};
    });
    return {sample,n:rows.length,categories,shortened:rows.filter(r=>r.brief.length<r.direct.length).length,counts,targets};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const replays=process.argv.slice(2).map(path=>readFileSync(path,"utf8").trim().split("\n").map(JSON.parse));
  for (const {sample,n,categories,shortened,counts,targets} of compareBrief(undefined,replays)) {
    console.log(JSON.stringify({sample,n,shortened,categories}));
    for (const row of counts) console.log(JSON.stringify({sample,...row}));
    for (const {key,results} of targets) for (const row of results) console.log(JSON.stringify({sample,key,...row}));
  }
}
