// Compare batches of eight searches with one shared page on a prior list.
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {Client} from "pg";
import {remoteMcp,randomToken} from "../../lib/cloud-mcp.mjs";
import {readEvidence,searchArchive} from "../../scripts/lib/tbrain-store.mjs";

process.env.BRAIN_SCHEMA="brain_dev";
const [host,port,control]=process.argv.slice(2);
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535 && control);
const previous=await import(pathToFileURL(resolve(control,"lib/cloud-mcp.mjs")));
const db=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});

const origin="https://synthetic.invalid",key=randomToken();
let sqlMs=0;
const pool={
  async query(){return {rows:[{capture:false,client_id:"test"}]};},
  async connect(){return {release(){},async query(...args){
    const start=performance.now();
    const result=await db.query(...args);
    sqlMs+=performance.now()-start;
    return result;
  }};},
};

async function call(episodes,query,shared) {
  const base={mode:"exact",query,limit:1};
  const searches=shared ? [{...base,episode_ids:episodes}] : episodes.map(episode_id=>({...base,episode_id}));
  const input={view:"cited",searches,text_limit:512};
  const handle=shared ? remoteMcp : previous.remoteMcp;
  const body=JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"explore_archive",arguments:input}});
  const request=new Request(origin+"/api/mcp",{method:"POST",headers:{Authorization:"Bearer "+key,
    "Content-Type":"application/json",Accept:"application/json, text/event-stream"},body});
  const payload=await (await handle(request,pool,{TBRAIN_ORIGIN:origin})).text();
  const {result}=JSON.parse(payload);
  assert.ok(result?.structuredContent && !result.isError);
  const response=result.structuredContent;
  assert.equal(response.pages.length,searches.length);
  assert.ok(response.pages.every(p=>p.next_offset===null));
  return {response,request:Buffer.byteLength(body),reply:Buffer.byteLength(payload)};
}
async function follow(episodes,query,shared) {
  const size=shared ? episodes.length : 8;
  const responses=[];
  sqlMs=0;
  const start=performance.now();
  for (let i=0;i<episodes.length;i+=size) responses.push(await call(episodes.slice(i,i+size),query,shared));
  const ms=performance.now()-start;
  const pages=responses.flatMap(r=>r.response.pages);
  assert.deepEqual(pages.flatMap(p=>p.matches),[0]);
  const passages=responses.flatMap(r=>r.response.passages);
  assert.equal(passages.length,1);
  return {ms,sqlMs,response:{pages,passages,episodes:responses.flatMap(r=>r.response.episodes)},
    request:responses.reduce((n,r)=>n+r.request,0),reply:responses.reduce((n,r)=>n+r.reply,0)};
}
await db.connect();
try {
  await db.query("begin isolation level repeatable read read only");
  assert.equal((await db.query("select count(*) n from brain_dev.evidence")).rows[0].n,"10000000");
  for (const n of [8,40]) for (let pass=0;pass<2;pass++) for (let i=0;i<20;i++) {
    const query="track"+(1000+389*i);
    const hits=[];
    for (let offset=0;offset<n;offset+=20) {
      const page=await searchArchive(db,"brain_dev",{mode:"episodes",query,offset,limit:Math.min(n,20)});
      hits.push(...page.hits);
    }
    const episodes=hits.map(h=>h.episode_id);
    assert.equal(new Set(episodes).size,n);
    const slot=(i*7)%n;
    const item=Number(/\bitem(\d+)\b/.exec(hits[slot].text)[1]);
    const needle="item"+(item-item%200+((item+79)%200));
    const first=(pass+i)%2, arms=[];
    for (const side of [first,1-first]) arms[side]=await follow(episodes,needle,side);
    const [a,b]=arms.map(v=>v.response);
    assert.deepEqual(a.passages,b.passages);
    assert.deepEqual(a.episodes,b.episodes);
    assert.deepEqual(a.pages[slot].matches,[0]);
    const [p]=b.passages;
    assert.ok(p.text.split(" ").includes(needle));
    const {evidence}=await readEvidence(db,"brain_dev",{id:p.id,context:0});
    assert.equal(evidence.id,p.id);
    assert.equal(evidence.episode_id,episodes[slot]);
    assert.equal(evidence.text,p.text);
    assert.equal(evidence.role,p.role);
    console.log(JSON.stringify({n,pass,i,first,sql:arms.map(a=>+a.sqlMs.toFixed(4)),ms:arms.map(a=>+a.ms.toFixed(4)),
      request:arms.map(a=>a.request),reply:arms.map(a=>a.reply)}));
  }
} finally {await db.end();}
