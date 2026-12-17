// Only for the disposable ten-million-passage fixture.
import assert from "node:assert/strict";
import {Client} from "pg";
import {exploreArchive} from "../../scripts/lib/archive-explore.mjs";
import {searchArchive} from "../../scripts/lib/tbrain-store.mjs";

const [host,port,trial]=process.argv.slice(2);
assert.ok(!trial || trial==="--relative");
const relative=trial==="--relative";
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535);
const client=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
await client.connect();
try {
  assert.equal((await client.query("select count(*) as n from brain_dev.evidence")).rows[0].n,"10000000");
  for (const depth of relative ? [10] : [2,5]) {
    let checked=0,faster=0;
    const counts=[0,0];
    const timings=[[],[]];
    for (let i=0;i<20;i++) {
      const searches=[];
      for (let j=0;j<(relative?4:8);j++) {
        const item="item"+(1000021+51000*(8*i+j));
        // The synthetic seed names each evidence ID md5('hit' || number).
        const {rows}=await client.query("select episode_id from brain_dev.evidence where id=md5($1)::uuid",["hit"+item.slice(4)]);
        searches.push({mode:"messages",query:j%2?"project":"project "+item,episode_id:rows[0].episode_id});
      }
      const results=[];
      for (const arm of i%2?[1,0]:[0,1]) {
        const input={view:"cited",text_limit:512,searches:searches.map(s=>({...s,limit:arm?10:depth,
          ...(arm && relative && {min_relative_score:0.4})})),
          ...(arm && !relative && {hit_budget:depth*8})};
        const start=performance.now();
        results[arm]=await exploreArchive(client,"brain_dev",input);
        timings[arm].push(performance.now()-start);
      }
      faster+=Number(timings[1][i]<timings[0][i]);
      for (const [arm,result] of results.entries()) {
        const n=result.pages.flatMap(p=>p.matches).length;
        counts[arm]+=n;
        if (!relative || !arm) assert.equal(n,depth*searches.length);
      }
      for (const [j,search] of searches.entries()) {
        const {hits}=await searchArchive(client,"brain_dev",{...search,limit:10});
        assert.equal(hits.length,10);
        for (const result of results) {
          const {matches,next_offset}=result.pages[j];
          assert.ok(matches.length);
          assert.equal(next_offset,matches.length);
          for (const [pos,k] of matches.entries()) {
            const p=result.passages[k];
            assert.equal(p.id,hits[pos].id);
            assert.equal(p.text,hits[pos].text);
            assert.equal(result.episodes[p.episode].episode_id,search.episode_id);
            checked++;
          }
        }
      }
    }
    const [fixed,shared]=timings.map(a=>{
      a.sort((x,y)=>x-y);
      return {p50_ms:+a[9].toFixed(2),p95_ms:+a[18].toFixed(2)};
    });
    console.log(JSON.stringify({depth,groups:20,checked,faster,fixed,
      ...(relative ? {relative:shared,counts} : {shared})}));
  }
} finally {await client.end();}
