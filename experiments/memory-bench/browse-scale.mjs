// Page through visible turns in four episodes on the isolated 10M fixture.
import assert from "node:assert/strict";
import {Client} from "pg";
import {exploreArchive} from "../../scripts/lib/archive-explore.mjs";
import {readEvidence} from "../../scripts/lib/tbrain-store.mjs";

const [host,port]=process.argv.slice(2);
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535);
const db=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
await db.connect();
try {
  await db.query("begin isolation level repeatable read read only");
  assert.equal((await db.query("select count(*) n from brain_dev.evidence")).rows[0].n,"10000000");
  const timings=[[],[]];
  let checked=0;
  for (let i=0;i<30;i++) {
    const inputs=Array.from({length:4},(_,j)=>"hit"+(1000031+51000*(i*4+j)));
    const {rows}=await db.query("select episode_id from brain_dev.evidence where id=any(array(select md5(k)::uuid from unnest($1::text[]) k))",[inputs]);
    assert.equal(new Set(rows.map(r=>r.episode_id)).size,4);
    const calls=rows.map(({episode_id})=>({mode:"browse",episode_id,limit:10}));
    const returned=[];
    for (const [page,times] of timings.entries()) {
      const start=performance.now();
      const result=await exploreArchive(db,"brain_dev",{view:"cited",text_limit:1600,searches:calls});
      times.push(performance.now()-start);
      assert.equal(result.pages.length,4);
      for (const [j,{matches,next_offset}] of result.pages.entries()) {
        assert.equal(matches.length,10);
        assert.equal(next_offset,(page+1)*10);
        calls[j].offset=next_offset;
        for (const k of matches) {
          const p=result.passages[k];
          assert.equal(result.episodes[p.episode].episode_id,rows[j].episode_id);
          (returned[j]??=[]).push(p);
        }
      }
    }
    for (const [j,items] of returned.entries()) {
      const {rows:source}=await db.query("select id from brain_dev.evidence where episode_id=$1 order by start_offset,id limit 20",[rows[j].episode_id]);
      assert.deepEqual(items.map(p=>p.id),source.map(r=>r.id));
      for (const p of items) {
        const {evidence}=await readEvidence(db,"brain_dev",{id:p.id,context:0});
        assert.equal(evidence.id,p.id);
        assert.equal(evidence.text,p.text);
        assert.equal(evidence.role,p.role);
        checked++;
      }
    }
  }
  const pages=timings.map(ms=>{
    ms.sort((a,b)=>a-b);
    return {p50:+ms[14].toFixed(3),p95:+ms[28].toFixed(3)};
  });
  console.log(JSON.stringify({groups:30,checked,pages}));
  await db.query("commit");
} finally {await db.end();}
