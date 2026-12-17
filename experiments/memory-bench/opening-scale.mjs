// Read-only, synthetic, 200 passages per episode. Request a text window
// late in each episode before comparing the cost of adding its opening.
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
  const timings=[[],[],[]];
  let checked=0;
  for (let i=0;i<30;i++) {
    const reads=Array.from({length:5},(_,j)=>1000171+51000*(5*i+j));
    const {rows}=await db.query(`select id from unnest($1::int[]) n
      join brain_dev.evidence on id=md5('hit'||n)::uuid`,[reads]);
    assert.equal(rows.length,5);
    const results=[];
    for (let j=0;j<3;j++) {
      const arm=(i+j)%3;
      const request={view:"cited",reads:rows,text_limit:1000,...[{}, {opening:true},{context:1}][arm]};
      const start=performance.now();
      results[arm]=await exploreArchive(db,"brain_dev",request);
      timings[arm].push(performance.now()-start);
    }
    for (const result of results) {
      assert.deepEqual(result.reads.map(k=>result.passages[k].id),rows.map(r=>r.id));
      for (const p of result.passages) {
        const {evidence}=await readEvidence(db,"brain_dev",{id:p.id,context:0});
        assert.equal(evidence.text,p.text);
        assert.equal(evidence.episode_id,result.episodes[p.episode].episode_id);
        assert.equal(evidence.role,p.role);
        checked++;
      }
    }
    const page=results[1];
    for (const k of page.reads) {
      const anchor=page.passages[k],first=page.passages[anchor.opening];
      const episode=page.episodes[anchor.episode].episode_id;
      const {rows:[original]}=await db.query(`select id from brain_dev.evidence
        where episode_id=$1 order by start_offset,id limit 1`,[episode]);
      assert.equal(first.id,original.id);
      assert.notEqual(first.id,anchor.id);
    }
  }
  const stats=timings.map(values=>{
    const sorted=values.toSorted((a,b)=>a-b);
    return {median_ms:+sorted[14].toFixed(3),p95_ms:+sorted[28].toFixed(3)};
  });
  console.log(JSON.stringify({groups:30,checked,plain:stats[0],opening:stats[1],nearby:stats[2]}));
  await db.query("commit");
} finally {await db.end();}
