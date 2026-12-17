// Compare two investigation strategies through the HTTP MCP handler in process.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Client} from "pg";
import {remoteMcp,randomToken} from "../../lib/cloud-mcp.mjs";
import {createTbrainTestDatabase} from "../../tests/helpers/tbrain-database.mjs";
import {searchArchive} from "../../scripts/lib/tbrain-store.mjs";
import {seed} from "./locomo-fixture.mjs";
import {format,inputs} from "./probe-bench.mjs";
import {compareCitations} from "./cited.mjs";
import {load} from "./score.mjs";

process.env.BRAIN_SCHEMA="brain_dev";
const args=process.argv.slice(2);
const cited=args[0]==="--cited";
if (cited) args.shift();
const [corpus,log,port]=args;
let group=0;
const origin="https://synthetic.invalid";
const samples=[];
function handler(client) {
  const text=[];
  const key=randomToken();
  const metrics={calls:0,sql:0,bytes:0};
  const pool={
    async query(){return {rows:[{capture:false,client_id:"test"}]};},
    async connect(){return {release(){},getTransactionStatus:()=>client.getTransactionStatus(),
      query(sql,args){metrics.sql++;return client.query(sql,args);}};},
  };
  const call=async(name,args)=>{
    const request=new Request(origin+"/api/mcp",{method:"POST",headers:{
      Authorization:"Bearer "+key,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:++metrics.calls,method:"tools/call",params:{name,arguments:args}})});
    const payload=await (await remoteMcp(request,pool,{TBRAIN_ORIGIN:origin})).text();
    metrics.bytes+=Buffer.byteLength(payload);
    const {result}=JSON.parse(payload);
    assert.ok(result?.structuredContent&&!result.isError,name+" failed");
    if (cited) text.push(result.content[0].text);
    return result.structuredContent;
  };
  return {call,metrics,text};
}

async function run(client,queries,batch) {
  const {call,metrics}=handler(client);
  const start=performance.now();
  const searches=queries.map(q=>({...q,mode:"messages",limit:4}));
  const pages=[],hits=[];
  if (batch) {
    const result=await call("explore_archive",{searches,preview_chars:128});
    for (const page of result.pages) {
      pages.push(page.next_offset);
      hits.push(page.matches.map(j=>result.passages[j]));
    }
  } else {
    for (const search of searches) {
      const result=await call("search_archive",{...search,view:"compact"});
      pages.push(result.next_offset);
      hits.push(result.hits);
    }
  }
  metrics.searchBytes=metrics.bytes;
  const reads=hits.filter(row=>row.length).map(([hit])=>({id:hit.id}));
  const originals=[];
  const options={context:1,text_limit:2000};
  if (batch && reads.length) originals.push(...(await call("explore_archive",{reads,...options})).reads);
  else for (const read of reads) originals.push(await call("read_evidence",{...read,...options}));
  metrics.ms=performance.now()-start;
  return {metrics,pages,hits,originals};
}

async function compare(client,queries,known) {
  if (cited) {
    for (const limit of [1,4]) await compareCitations(client,queries,known,handler,group,limit);
    group++;
    return;
  }
  const arms=[];
  for (const i of samples.length%2?[1,0]:[0,1]) arms[i]=await run(client,queries,i);
  const [one,many]=arms;
  const ids=arm=>arm.hits.map(row=>row.map(h=>h.id));
  assert.deepEqual(ids(many),ids(one));
  assert.deepEqual(many.pages,one.pages);
  assert.deepEqual(many.originals,one.originals);
  for (const result of many.originals) assert.equal(result.state,"retrieved");
  for (const [i,row] of many.hits.entries()) for (const [j,h] of row.entries()) {
    const text=known ? known.get(h.id).text : one.hits[i][j].text;
    if (!known) assert.ok(text.split(" ").includes(queries[i].query));
    assert.equal(h.text,text.slice(h.text_offset,h.text_offset+h.text.length));
  }
  samples.push({hits:many.hits.flat().length,opens:many.originals.length,serial:one.metrics,batch:many.metrics});
}

if (corpus==="--scale") {
  assert.ok(log?.startsWith("/") && +port>0 && +port<=65535);
  const client=new Client({host:log,port:+port,database:"tbrain_ten_million",
    options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
  await client.connect();
  try {
    assert.equal((await client.query("select count(*) as n from brain_dev.evidence")).rows[0].n,"10000000");
    for (let i=0;i<12;i++) {
      const queries=[];
      for (let j=0;j<8;j++) {
        const query="item"+(1200021+91000*(8*i+j));
        const {hits}=await searchArchive(client,"brain_dev",{mode:"exact",query});
        queries.push({query:"project",episode_id:hits[0].episode_id});
      }
      await compare(client,queries);
      if (!cited) assert.equal(samples.at(-1).hits,32);
    }
  } finally {await client.end();}
} else {
  const logged=inputs(corpus,log);
  assert.deepEqual(logged.records,load("agent-probes"));
  for (const [index,{conversation,qa}] of JSON.parse(readFileSync(corpus,"utf8")).entries()) {
    const queries=index ? qa.slice(0,16).map(r=>r.question) : logged.queries;
    for (const [k,turns] of Object.entries(conversation)) {
      if (/^session_\d+$/.test(k)) conversation[k]=turns.filter(t=>t.text?.trim());
    }
    const {client,close}=await createTbrainTestDatabase();
    try {
      const known=await seed(client,index,conversation,(turn,key)=>format(conversation,turn,key));
      for (let j=0;j<queries.length;j+=8) {
        await compare(client,queries.slice(j,j+8).map(query=>({query})),known);
      }
    } finally {await close();}
  }
}
const sum=fn=>samples.reduce((total,row)=>total+fn(row),0);
const stats=arm=>{
  const times=samples.map(row=>row[arm].ms).sort((a,b)=>a-b);
  const percentile=p=>Number(times[Math.ceil(times.length*p)-1].toFixed(2));
  return {p50_ms:percentile(.5),p95_ms:percentile(.95),
    ...Object.fromEntries(["calls","sql","searchBytes","bytes"].map(key=>[key,sum(row=>row[arm][key])]))};
};
if (!cited) console.log(JSON.stringify({fixture:corpus==="--scale"?"10M-scoped":"LoCoMo",groups:samples.length,
  hits:sum(row=>row.hits),opens:sum(row=>row.opens),faster:sum(row=>Number(row.batch.ms<row.serial.ms)),
  serial:stats("serial"),batch:stats("batch")}));
