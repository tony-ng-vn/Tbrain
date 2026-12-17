// Replay two search calls on the same open connection, with a fresh cache per question.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Client} from "pg";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {createTbrainTestDatabase} from "../../tests/helpers/tbrain-database.mjs";
import * as current from "../../scripts/lib/tbrain-store.mjs";
import {seed} from "./locomo-fixture.mjs";
import {format,inputs} from "./probe-bench.mjs";
import {load} from "./score.mjs";

const [corpus,log,checkout,port]=process.argv.slice(2);
const previous=await import(pathToFileURL(resolve(checkout,"scripts/lib/tbrain-store.mjs")));
const variants={messages:{mode:"messages"},grouped:{mode:"episodes",per_episode:5},episodes:{mode:"episodes"}};
const samples={};
async function replay(client,request,order) {
  const arms=[];
  for (const k of [order,1-order]) {
    const api=k ? current : previous;
    const config={cache:new Map(),exclusive:true};
    const start=performance.now();
    const first=await api.searchArchive(client,"brain_dev",{...request,limit:2},config);
    const mid=performance.now();
    const rest=first.next_offset===null ? null :
      await api.searchArchive(client,"brain_dev",{...request,offset:first.next_offset,limit:8},config);
    const end=performance.now();
    arms[k]={first,rest,open:mid-start,follow:end-mid,total:end-start};
  }
  const [base,now]=arms;
  assert.deepEqual(base.first,now.first);
  assert.deepEqual(base.rest,now.rest);
  return arms;
}

if (corpus==="--scale") {
  assert.ok(log?.startsWith("/") && +port>0 && +port<=65535);
  const client=new Client({host:log,port:+port,database:"tbrain_ten_million",
    options:"-c search_path=brain_dev,public -c statement_timeout=12000 -c default_transaction_read_only=on"});
  await client.connect();
  try {
    assert.equal((await client.query("select count(*) as n from brain_dev.evidence")).rows[0].n,"10000000");
    for (const scoped of [true,false]) {
      const rows=samples[scoped?"scoped":"broad"]=[];
      for (let i=0;i<20;i++) {
        const scope=scoped ? {
          episode_id:(await current.searchArchive(client,"brain_dev",{mode:"exact",query:"item"+(1279421+431001*i)})).hits[0].episode_id,
          query:"project",
        } : {query:"topic"+((421+37*i)%1000)};
        const arms=await replay(client,{...scope,mode:"messages",view:"compact"},i%2);
        const {first,rest}=arms[1];
        assert.equal(first.next_offset,2);
        assert.equal(rest.hits.length,8);
        for (const hit of [...first.hits,...rest.hits]) {
          assert.ok(hit.text.split(" ").includes(scope.query));
          const {evidence}=await current.readEvidence(client,"brain_dev",{id:hit.id,context:0});
          assert.equal(evidence.id,hit.id);
          assert.equal(evidence.text,hit.text);
        }
        rows.push({arms,count:10});
      }
    }
  } finally {await client.end();}
} else {
  const logged=inputs(corpus,log);
  assert.deepEqual(logged.records,load("agent-probes"));
  for (const [index,{conversation,qa}] of JSON.parse(readFileSync(corpus,"utf8")).entries()) {
    const queries=index ? qa.slice(0,20).map(r=>r.question) : logged.queries;
    for (const [k,turns] of Object.entries(conversation)) {
      if (/^session_\d+$/.test(k)) conversation[k]=turns.filter(t=>t.text?.trim());
    }
    const {client,close}=await createTbrainTestDatabase();
    try {
      const known=await seed(client,index,conversation,(turn,key)=>format(conversation,turn,key));
      for (const [name,options] of Object.entries(variants)) {
        const rows=samples[name]??=[];
        for (const [i,query] of queries.entries()) {
          const request={...options,query,view:"compact"};
          const arms=await replay(client,request,(index+i)%2);
          const now=arms[1];
          const ten=await current.searchArchive(client,"brain_dev",{...request,limit:10});
          const hits=now.first.hits.concat(now.rest?.hits??[]);
          assert.deepEqual(hits,ten.hits);
          assert.equal(now.rest?.next_offset??null,ten.next_offset);
          for (const hit of hits) {
            const p=known.get(hit.id);
            assert.equal(hit.episode_id,p.episode);
            assert.equal(hit.text,p.text);
            assert.equal(hit.speaker,p.speaker);
          }
          if (now.rest) {
            const [hit]=now.rest.hits;
            const {evidence}=await current.readEvidence(client,"brain_dev",{id:hit.id,context:0});
            assert.equal(evidence.id,hit.id);
            assert.equal(evidence.text,hit.text);
          }
          rows.push({arms,count:hits.length});
        }
      }
    } finally {await close();}
  }
}
for (const [mode,rows] of Object.entries(samples)) {
  const paired=rows.filter(r=>r.arms[1].rest);
  const summary={mode,queries:rows.length,continued:paired.length,hits:rows.reduce((n,r)=>n+r.count,0)};
  for (const key of ["open","follow","total"]) {
    const selected=key==="open" ? rows : paired;
    const times=[0,1].map(k=>selected.map(r=>r.arms[k][key]).sort((a,b)=>a-b));
    const percentile=q=>times.map(xs=>+xs[Math.ceil(q*xs.length)-1].toFixed(3));
    summary[key]={p50:percentile(.5),p95:percentile(.95),faster:selected.filter(r=>r.arms[1][key]<r.arms[0][key]).length};
  }
  console.log(JSON.stringify(summary));
}
