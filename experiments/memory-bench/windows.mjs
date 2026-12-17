// Compare against an unmodified reader, alternating order within one snapshot.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {Client} from "pg";
import {createTbrainTestDatabase} from "../../tests/helpers/tbrain-database.mjs";
import {searchArchive} from "../../scripts/lib/tbrain-store.mjs";
import {format,inputs} from "./probe-bench.mjs";
import {load} from "./score.mjs";
import {seed} from "./locomo-fixture.mjs";

const [base,corpus,log,host,port,extra]=process.argv.slice(2);
const control=await import(pathToFileURL(base+"/scripts/lib/tbrain-store.mjs"));
const logged=inputs(corpus,log);
assert.deepEqual(logged.records,load("agent-probes"));
const trials=new Map();
async function compare(db,group,request,check,reverse=false) {
  if (!trials.has(group)) trials.set(group,[]);
  const rows=trials.get(group);
  const pair=[];
  const socket=db.connection.stream;
  for (const arm of rows.length%2!==Number(reverse)?[1,0]:[0,1]) {
    const fn=arm?searchArchive:control.searchArchive;
    const startBytes=socket.bytesRead;
    const start=performance.now();
    const page=await fn(db,"brain_dev",request);
    pair[arm]={ms:performance.now()-start,bytes:socket.bytesRead-startBytes,page};
    assert.ok(pair[arm].bytes>0);
  }
  assert.deepEqual(pair[1].page,pair[0].page);
  const {hits}=pair[1].page;
  let checked=0;
  for (const h of hits) {
    for (const item of request.context || request.focus ? [...h.before,h,...h.after] : [h]) {
      check(item,h);
      checked++;
    }
  }
  rows.push({ms:pair.map(v=>v.ms),bytes:pair.map(v=>v.bytes),checked});
}
function report(sample) {
  for (const [group,rows] of trials) {
    const stat=(key,q)=>[0,1].map(i=>{
      const sorted=rows.map(r=>r[key][i]).sort((a,b)=>a-b);
      return +sorted[Math.ceil(q*rows.length)-1].toFixed(3);
    });
    console.log(JSON.stringify({sample,group,n:rows.length,checked:rows.reduce((n,r)=>n+r.checked,0),
      faster:rows.filter(r=>r.ms[1]<r.ms[0]).length,
      bytes:[0,1].map(i=>rows.reduce((n,r)=>n+r.bytes[i],0)),p50:stat("ms",.5),p95:stat("ms",.95)}));
  }
  trials.clear();
}
for (const [index,{conversation,qa}] of JSON.parse(readFileSync(corpus)).entries()) {
  const {client,close}=await createTbrainTestDatabase();
  try {
    for (const [k,turns] of Object.entries(conversation)) {
      if (/^session_\d+$/.test(k)) conversation[k]=turns.filter(t=>t.text?.trim());
    }
    const known=await seed(client,index,conversation,(t,k)=>format(conversation,t,k));
    const check=(item,h)=>{
      const p=known.get(item.id);
      assert.equal(p.episode,h.episode_id);
      assert.equal(p.speaker,item.speaker);
      assert.equal(p.text,item.text);
      if (item.relative_position) assert.equal(item.relative_position,p.j-known.get(h.id).j);
    };
    await client.query("begin isolation level repeatable read read only");
    const questions=index ? qa.slice(20,60).map(q=>q.question) : logged.queries;
    for (const query of questions) {
      const req={mode:"episodes",per_episode:5,query,view:"compact"};
      await compare(client,"one",{...req,limit:1,context:1},check);
      await compare(client,"focus",{...req,limit:5,focus:5,context_limit:5},check);
      await compare(client,"wide",{...req,limit:10,context:12},check);
      if (extra==="candidates") {
        for (const mode of ["episodes","messages"]) {
          await compare(client,mode,{mode,query,limit:10,view:"compact"},check);
        }
      }
    }
    await client.query("commit");
  } finally {await close();}
  if (!index) report("probes");
}
report("additional");

assert.ok(host?.startsWith("/") && +port>0 && +port<=65535);
const db=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
await db.connect();
try {
  await db.query("begin isolation level repeatable read read only");
  assert.equal((await db.query("select count(*) n from brain_dev.evidence")).rows[0].n,"10000000");
  for (const [start,reverse] of [[2000021,false],[2000021,true],[5000171,false],[5000171,true]]) {
    for (let i=0;i<40;i++) {
      const {rows:[{episode_id}]}=await db.query("select episode_id from brain_dev.evidence where id=md5($1)::uuid",["hit"+(start+51000*i)]);
      const {rows}=await db.query("select id,quote from brain_dev.evidence where episode_id=$1 order by start_offset,id",[episode_id]);
      assert.equal(rows.length,200);
      const check=(item,h)=>{
        assert.equal(h.episode_id,episode_id);
        const anchor=rows.findIndex(r=>r.id===h.id);
        const pos=rows.findIndex(r=>r.id===item.id);
        assert.equal(rows[pos].quote,item.text);
        if (item.relative_position) assert.equal(item.relative_position,pos-anchor);
      };
      const req={mode:"messages",query:"project",episode_id,view:"compact"};
      await compare(db,"scale-focus",{...req,limit:5,focus:5,context_limit:5},check,reverse);
      await compare(db,"scale-wide",{...req,limit:10,context:12},check,reverse);
    }
    report(String(start)+(reverse?"-repeat":"-first"));
  }
  await db.query("commit");
} finally {await db.end();}
