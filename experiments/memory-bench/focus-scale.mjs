// Only for the disposable 10M fixture with 200 short passages per episode.
import assert from "node:assert/strict";
import {Client} from "pg";
import {searchArchive} from "../../scripts/lib/tbrain-store.mjs";

const [host,port]=process.argv.slice(2);
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535);
const db=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
const arms={split:{context:2},shared:{focus:5},spread:{focus:1}};
const names=Object.keys(arms);
async function measure(pass) {
  const times=Object.fromEntries(names.map(name=>[name,[]]));
  const counts={split:0,shared:0,spread:0};
  for (let i=0;i<30;i++) {
    const {rows:[{episode_id}]}=await db.query(
      "select episode_id from brain_dev.evidence where id=md5($1)::uuid",["hit"+(1000021+51000*i)]);
    const request={episode_id,query:"project",mode:"messages",view:"compact",limit:5,context_limit:5};
    const pages={};
    for (let j=0;j<names.length;j++) {
      const name=names[(i+(pass==="first"?j:2-j))%names.length];
      const start=performance.now();
      pages[name]=await searchArchive(db,"brain_dev",{...request,...arms[name]});
      times[name].push(performance.now()-start);
    }
    const {rows}=await db.query("select id,quote from brain_dev.evidence where episode_id=$1 order by start_offset,id",[episode_id]);
    assert.equal(rows.length,200);
    const ranked=pages.split.hits.map(h=>h.id);
    assert.equal(ranked.length,5);
    for (const name of names) {
      const {hits,next_offset}=pages[name];
      assert.deepEqual(hits.map(h=>h.id),ranked);
      assert.equal(next_offset,5);
      const seen=new Set();
      for (const hit of hits) {
        assert.equal(hit.episode_id,episode_id);
        const anchor=rows.findIndex(r=>r.id===hit.id);
        assert.ok(anchor>=0);
        for (const item of [...hit.before,hit,...hit.after]) {
          const r=rows[anchor+(item===hit?0:item.relative_position)];
          assert.equal(r.id,item.id);
          assert.equal(r.quote,item.text);
          assert.ok(!seen.has(item.id));
          seen.add(item.id);
        }
      }
      assert.ok(seen.size>5 && seen.size<=10);
      counts[name]+=seen.size;
    }
  }
  const result={pass,groups:30,counts};
  for (const name of names) {
    const sorted=times[name].sort((a,b)=>a-b);
    result[name]={p50_ms:+sorted[14].toFixed(3),p95_ms:+sorted[28].toFixed(3)};
  }
  console.log(JSON.stringify(result));
}

await db.connect();
try {
  await db.query("begin isolation level repeatable read read only");
  assert.equal((await db.query("select count(*) n from brain_dev.evidence")).rows[0].n,"10000000");
  await measure("first");
  await measure("repeat");
  await db.query("commit");
} finally {await db.end();}
