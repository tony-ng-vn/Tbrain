// Use only the two pinned public inputs and disposable loopback databases.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { searchArchive, readEvidence } from "../../scripts/lib/tbrain-store.mjs";
import { inputs, format, tokens } from "./probe-bench.mjs";
import { seed } from "./locomo-fixture.mjs";
import { load } from "./score.mjs";

const [corpus,log,flag]=process.argv.slice(2);
assert.ok(!flag || flag==="--focus");
const focused=flag==="--focus";
const logged=inputs(corpus,log);
assert.deepEqual(logged.records,load("agent-probes"));
const controls=load("probe-text");
const variants=focused ? {
  ten:{limit:10}, split:{limit:5,context:2,context_limit:5},
  shared:{limit:5,focus:5,context_limit:5}, spread:{limit:5,focus:1,context_limit:5},
} : {
  ten:{limit:10}, split:{limit:5,context:2,context_limit:5},
  expand:{limit:10,context:2,context_limit:10}, uncapped:{limit:5,context:2},
};
const names=Object.keys(variants);

async function replay(index,{conversation,qa}) {
  const questions=index ? qa.flatMap((v,q)=>q<20 || v.category===5 ? [] :
    [{q,query:v.question,gold:[...new Set(v.evidence.flatMap(s=>s.split(";").map(w=>w.trim())))]}])
    : logged.questions.map((v,i)=>({...v,query:logged.queries[i]}));
  for (const [k,turns] of Object.entries(conversation)) {
    if (/^session_\d+$/.test(k)) conversation[k]=turns.filter(t=>t.text?.trim());
  }
  const {client,close}=await createTbrainTestDatabase();
  try {
    const known=await seed(client,index,conversation,(t,k)=>format(conversation,t,k));
    const label=p=>conversation["session_"+p.i][p.j].dia_id;
    const labels=new Set([...known.values()].map(label));
    const search=(query,name)=>searchArchive(client,"brain_dev",{
      query,mode:"episodes",view:"compact",per_episode:5,...variants[name],
    });
    for (const name of names) await search("What books were discussed?",name);
    const rows=[];
    for (const [i,{q,query,gold,adversarial}] of questions.entries()) {
      const row={q,adversarial:!!adversarial,missing:!adversarial && (!gold.length || gold.some(id=>!labels.has(id)))};
      for (let j=0;j<names.length;j++) {
        const name=names[(i+j)%names.length];
        const start=performance.now();
        const page=await search(query,name);
        const ms=performance.now()-start;
        const ids=[],snippets=[],anchors=[];
        for (const hit of page.hits) {
          const anchor=known.get(hit.id);
          anchors.push(label(anchor));
          if (variants[name].focus) assert.ok(hit.before.length+hit.after.length<=variants[name].focus);
          for (const item of [...hit.before??[],hit,...hit.after??[]]) {
            const p=known.get(item.id);
            assert.equal(p.episode,hit.episode_id);
            assert.equal(p.speaker,item.speaker);
            assert.equal(p.text,item.text);
            if (variants[name].context_limit && item!==hit) {
              assert.equal(item.relative_position,p.j-anchor.j);
              assert.ok(Math.abs(item.relative_position)<=(variants[name].focus?12:2));
            }
            ids.push(label(p));
            snippets.push(item.text);
          }
        }
        if (variants[name].context_limit) {
          assert.equal(new Set(ids).size,ids.length);
          assert.ok(ids.length-anchors.length<=variants[name].context_limit);
        }
        row[name]={ids,anchors,next:page.next_offset,ms,bytes:Buffer.byteLength(JSON.stringify(page)),
          tokens:tokens(Array.from(snippets.join("\n")).length),
          any:gold.some(id=>ids.includes(id)),all:gold.length>0 && gold.every(id=>ids.includes(id))};
      }
      if (!index) assert.deepEqual(row.ten.ids,controls[i].five.ids);
      if (focused) {
        assert.equal(row.shared.next,row.split.next);
        assert.equal(row.spread.next,row.split.next);
        assert.deepEqual(row.shared.anchors,row.split.anchors);
        assert.deepEqual(row.spread.anchors,row.split.anchors);
      } else {
        assert.deepEqual(row.split.anchors,row.uncapped.anchors);
        assert.deepEqual(row.expand.anchors,row.ten.anchors);
        assert.ok(row.split.ids.every(id=>row.uncapped.ids.includes(id)));
      }
      // Open every unique citation across all four responses outside the timers.
      const seen=new Set(names.flatMap(n=>row[n].ids));
      for (const p of known.values()) if (seen.has(label(p))) {
        const {evidence}=await readEvidence(client,"brain_dev",{id:p.id,context:0});
        assert.equal(evidence.id,p.id);
        assert.equal(evidence.text,p.text);
      }
      row.reads=seen.size;
      rows.push(row);
    }
    return rows;
  } finally { await close(); }
}

function summarize(index,rows) {
  const graded=rows.filter(r=>!r.adversarial);
  const digest=createHash("sha256");
  const result={index,n:rows.length,graded:graded.length,missing:graded.filter(r=>r.missing).length,
    reads:rows.reduce((n,r)=>n+r.reads,0)};
  for (const name of names) {
    const count=f=>graded.filter(r=>f(r[name],focused?r.split:r.ten)).length;
    const values=k=>rows.map(r=>r[name][k]).sort((a,b)=>a-b);
    const mid=k=>Math.floor((values(k)[Math.floor((rows.length-1)/2)]+values(k)[Math.floor(rows.length/2)])/2);
    const times=values("ms");
    const time=q=>+times[Math.floor((times.length-1)*q+0.5)].toFixed(2);
    for (const r of rows) digest.update(JSON.stringify([name,r.q,r[name].ids]));
    result[name]={any:count(a=>a.any),all:count(a=>a.all),
      gained:count((a,b)=>a.all&&!b.all),lost:count((a,b)=>!a.all&&b.all),
      tokens:mid("tokens"),bytes:mid("bytes"),p50:time(.5),p95:time(.95)};
  }
  console.log(JSON.stringify({...result,digest:digest.digest("hex")}));
}

const extra=[];
for (const [i,history] of JSON.parse(readFileSync(corpus,"utf8")).entries()) {
  const rows=await replay(i,history);
  summarize(i,rows);
  if (i) extra.push(...rows);
}
summarize("additional",extra);
