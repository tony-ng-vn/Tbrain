// Refill 40 places when alternate turns were already read on an earlier call.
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
  for (const width of [1,4,10,40]) {
    const times=[[],[]],bytes=[0,0];
    let checked=0,faster=0;
    for (let i=0;i<30;i++) {
      const inputs=Array.from({length:width},(_,j)=>"hit"+(1000031+7100*(i*width+j)));
      const {rows}=await db.query(`select e.episode_id, array(
        select id from brain_dev.evidence where episode_id=e.episode_id order by start_offset,id limit $2
      ) ids from brain_dev.evidence e where e.id=any(array(select md5(k)::uuid from unnest($1::text[]) k))
      order by e.id`,[inputs,80/width]);
      const episode_ids=rows.map(r=>r.episode_id);
      assert.equal(new Set(episode_ids).size,width);
      const sequence=Array.from({length:80/width},(_,j)=>rows.map(r=>r.ids[j])).flat();
      // Stagger the skipped positions across episodes so a single offset
      // cannot substitute for exclusions even with forty conversations.
      const prior=sequence.filter((_,j)=>(Math.floor(j/width)+j%width)%2===0);
      const expected=Array.from({length:40/width},(_,i)=>rows.map((r,j)=>r.ids[2*i+1-j%2])).flat();
      const pages=[[],[]];
      for (const arm of i%2?[1,0]:[0,1]) {
        const start=performance.now();
        let offset=0;
        while (pages[arm].length<40) {
          const search={mode:"browse",episode_ids,limit:40,offset,...(arm && {exclude_evidence_ids:prior})};
          const request={searches:[search],view:"cited",text_limit:1600};
          const page=await exploreArchive(db,"brain_dev",request);
          bytes[arm]+=Buffer.byteLength(JSON.stringify(request))+Buffer.byteLength(JSON.stringify(page));
          const [part]=page.pages;
          assert.equal(part.next_offset,offset+40);
          for (const n of part.matches) {
            const p=page.passages[n];
            if (arm || !prior.includes(p.id)) pages[arm].push({...p,episode:page.episodes[p.episode]});
          }
          offset=part.next_offset;
          assert.ok(offset<=(arm?40:80));
        }
        // Restore round-robin order after the client removes previously read turns.
        if (!arm) {
          const byEpisode=new Map(episode_ids.map(id=>[id,[]]));
          for (const p of pages[arm]) byEpisode.get(p.episode.episode_id).push(p);
          pages[arm]=Array.from({length:40/width},(_,i)=>episode_ids.map(id=>byEpisode.get(id)[i])).flat();
        }
        times[arm].push(performance.now()-start);
      }
      faster+=Number(times[1][i]<times[0][i]);
      assert.deepEqual(pages[1],pages[0]);
      assert.deepEqual(pages[1].map(p=>p.id),expected);
      for (const p of pages[1]) {
        const {evidence}=await readEvidence(db,"brain_dev",{id:p.id,context:0});
        assert.equal(evidence.id,p.id);
        assert.equal(evidence.episode_id,p.episode.episode_id);
        assert.equal(evidence.text,p.text);
        assert.equal(evidence.role,p.role);
        checked++;
      }
    }
    const [before,after]=times.map(v=>{
      v.sort((a,b)=>a-b);
      return {median:+((v[14]+v[15])/2).toFixed(3),p95:+v[28].toFixed(3)};
    });
    console.log(JSON.stringify({width,checked,faster,bytes,before,after}));
  }
  await db.query("commit");
} finally {await db.end();}
