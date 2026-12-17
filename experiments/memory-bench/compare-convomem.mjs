import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { goals, load } from "./score.mjs";

// Message relevance is binary. Precision divides by the number returned,
// even on short pages. Count an empty response as zero on every measure.
export function scoreMessages(rows,key,k) {
  assert.ok(rows.length && Number.isSafeInteger(k) && k>0);
  assert.equal(new Set(rows.map(r=>r.index)).size,rows.length);
  const totals={hitRate:0,evidenceRecall:0,allEvidenceRecall:0,precision:0,mrr:0,ndcg:0};
  let relevant=0,found=0,returned=0;
  const discount=i=>1/Math.log2(i+2);
  for (const row of rows) {
    const {size,gold}=row;
    assert.ok(gold.length && Number.isSafeInteger(size));
    for (const ids of [gold,row[key]]) {
      assert.equal(ids.length,new Set(ids).size);
      assert.ok(ids.every(i=>Number.isSafeInteger(i) && i>=0 && i<size));
    }
    const top=row[key].slice(0,k);
    const ranks=top.flatMap((id,i)=>gold.includes(id)?[i]:[]);
    relevant+=gold.length;
    returned+=top.length;
    found+=ranks.length;
    totals.hitRate+=Number(ranks.length>0);
    totals.evidenceRecall+=ranks.length/gold.length;
    totals.allEvidenceRecall+=Number(ranks.length===gold.length);
    totals.precision+=ranks.length/Math.max(1,top.length);
    totals.mrr+=ranks.length ? 1/(ranks[0]+1) : 0;
    const ideal=gold.slice(0,k).reduce((s,_,i)=>s+discount(i),0);
    totals.ndcg+=ranks.reduce((s,i)=>s+discount(i),0)/ideal;
  }
  for (const metric of Object.keys(totals)) totals[metric]/=rows.length;
  return {...totals,evidenceRecallMicro:found/relevant,precisionMicro:found/Math.max(1,returned)};
}

export function publishedMetrics(rows,arm) {
  const scores={};
  for (const k of [5,10]) {
    for (const [name,value] of Object.entries(scoreMessages(rows,arm,k))) {
      scores[name+k]=+(100*value).toFixed(10);
    }
  }
  const names={hitRate:"hitAt10",evidenceRecall:"evidenceRecallAt10",allEvidenceRecall:"allEvidenceRecallAt10",
    precision:"precisionAt10",mrr:"mrr",ndcg:"ndcgAt10"};
  for (const category of new Set(rows.map(r=>r.category))) {
    const result=scoreMessages(rows.filter(r=>r.category===category),arm,10);
    for (const [key,label] of Object.entries(names)) scores[category+"."+label]=+(100*result[key]).toFixed(10);
  }
  return scores;
}

export function messageComparison() {
  const local=load("convomem-messages");
  const reference=load("convomem-reported");
  assert.deepEqual(local.map(r=>r.index),reference.map(r=>r.index));
  const rows=reference.map((r,i)=>({...r,episodes:local[i].episodes,messages:local[i].messages}));
  const episodes=publishedMetrics(rows,"episodes");
  const messages=publishedMetrics(rows,"messages");
  return goals().filter(r=>r.group==="ConvoMem 525 retrieval").map(({metric,best,goal})=>
    ({metric,reported:best,goal,episodes:episodes[metric],messages:messages[metric]}));
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  console.table(process.argv[2]==="--messages" ? messageComparison() : publishedMetrics(load("convomem-reported"),"reported"));
}
