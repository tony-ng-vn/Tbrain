import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function load(name) {
  return readFileSync(new URL(`data/${name}.jsonl`,import.meta.url),"utf8").trim().split("\n").map(line => JSON.parse(line));
}

// Upstream LongMemEval discounts the first two positions equally.
export function metrics(gold, ranked, k) {
  assert.ok(gold.length && new Set(gold).size === gold.length);
  assert.equal(new Set(ranked).size,ranked.length);
  const hits = ranked.slice(0,k).map(id => Number(gold.includes(id)));
  const dcg = a => a.reduce((s,n,i) => s + n / Math.log2(Math.max(2,i+1)),0);
  return { all: Number(gold.every(id => ranked.slice(0,k).includes(id))),
    any: Number(hits.includes(1)), ndcg: dcg(hits) / dcg(Array(Math.min(gold.length,k)).fill(1)) };
}

export function summarize(rows) {
  assert.equal(rows.length,new Set(rows.map(r=>r.id)).size);
  const summary = [];
  for (const type of ["overall",...new Set(rows.map(r=>r.type))]) {
    const part = rows.filter(r=>type==="overall" || r.type===type);
    for (const mode of ["literal","anyTerm","bm25","combined"]) {
      const stats = { type, mode, n:part.length };
      for (const k of [1,5,10]) {
        const scores = part.map(r => metrics(r.gold,r[mode],k));
        for (const key of ["all","any","ndcg"]) {
          const sum = scores.reduce((s,v)=>s+v[key],0);
          stats[key+k] = key==="ndcg" ? +(sum/part.length).toFixed(5) : sum;
        }
      }
      summary.push(stats);
    }
  }
  return summary;
}

export function target(best, kind) {
  assert.ok(Number.isFinite(best) && best>=0);
  if (kind==="lower") return best/2;
  if (kind==="throughput") return best*2;
  assert.ok(kind==="score" && best<=100);
  return (100+best)/2;
}

export function goals() {
  const groups = new Map();
  function record(group,metric,name,value,kind="score") {
    if (value===null) return;
    const key = JSON.stringify([group,metric]);
    const previous = groups.get(key);
    if (previous && (kind==="lower" ? previous.best<value : previous.best>value)) return;
    if (previous?.best===value) { previous.names.push(name); return; }
    groups.set(key,{group,metric,names:[name],best:value,goal:+target(value,kind).toFixed(9),kind});
  }
  for (const {task,n,reference} of load("pooled")) {
    for (const [metric,rate] of Object.entries(reference)) {
      // Exact hit counts prevent six-place rounding from shifting an integer target.
      const value=metric.startsWith("hit_rate_") ? Math.round(rate*n)/n : rate;
      record("ConvoMem pooled "+task,metric,"memsystem-pi Qwen3-Embedding-4B",100*value,
        metric.startsWith("mean_foreign_persona_") ? "lower" : "score");
    }
  }
  for (const row of load("aml")) {
    for (const [key,value] of Object.entries(row.values)) {
      record("AML2 "+row.board.split("-")[1],key,row.id,value);
    }
  }
  for (const row of load("amb")) {
    const group = row.group+" "+row.origin;
    record(group,row.metric,row.name,row.value);
    if (row.usdPer1k!=null) record(group,"usdPer1k",row.name,row.usdPer1k,"lower");
  }
  for (const row of load("agent-probes")) {
    for (const [key,value] of Object.entries(row.scores)) {
      record("Agent Memory Bench conv-26",key,row.name,value,["correctPct","refusalPct"].includes(key)?"score":"lower");
    }
  }
  for (const row of load("mem0")) {
    for (const key of ["score","searchP50","searchP95","totalP50","totalP95","tokens"]) {
      if (key in row) record("Mem0 LoCoMo",key,row.name,row[key],key==="score"?"score":"lower");
    }
  }
  for (const row of load("tax")) {
    for (const key of ["single","multi","temporal","open","all","build","query"]) {
      record("MemoryTax "+row.model,key,row.name,row[key],["build","query"].includes(key)?"lower":"score");
    }
  }
  for (const row of load("hebb")) {
    const group="LoCoMo Hebb Mind v4";
    record(group,"hit10",row.config,100*row.hits/1978);
    record(group,"recall10",row.config,100*row.meanRecall);
    record(group,"avgRetrievalMs",row.config,row.avgRetrievalMs,"lower");
  }
  for (const row of [...load("studies"),...load("mempalace"),...load("memorai")]) {
    for (const [key,value] of Object.entries(row.scores)) record(row.group,key,row.name,value);
  }
  // D-ACR evaluates dialogue evidence in variable-size results. Covered
  // turn counts describe the retrieval scope, not quality percentages.
  for (const row of load("dacr")) {
    for (const [key,value] of Object.entries(row.scores)) record(row.dataset+" D-ACR",key,row.name,value);
  }
  for (const row of load("cuemap")) {
    const group = "LongMemEval CueMap v0.7.5";
    for (const [key,value] of Object.entries(row.scores)) record(group,key,row.name,value);
    for (const [key,value] of Object.entries(row.tokens)) record(group,key,row.name,value,"lower");
  }
  for (const row of load("claims")) {
    for (const [key,value] of Object.entries(row.scores)) {
      if (["ndcg10","all5Rate","turnAll5","turnAll50"].includes(key)) {
        record(row.group,key==="all5Rate"?"all5":key,row.name,+(100*value).toFixed(9));
      } else if (["all5","any5","all10","any10"].includes(key)) {
        record(row.group,key,row.name,100*value/row.n);
      } else record(row.group+" / "+row.name,key,row.name,value,["accuracy","score"].includes(key)?"score":"lower");
    }
  }
  return [...groups.values()];
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (process.argv[2]==="targets") {
    for (const g of goals()) console.log(JSON.stringify(g));
  } else {
    const rows = process.argv[2] ? readFileSync(process.argv[2],"utf8").trim().split("\n").map(s=>JSON.parse(s)) : load("longmemeval");
    assert.equal(rows.length,470);
    console.table(summarize(rows));
  }
}
