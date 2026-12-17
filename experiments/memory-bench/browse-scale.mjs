// Check two pages against independent branches on the 10M fixture.
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {Client} from "pg";
import {exploreArchive} from "../../scripts/lib/archive-explore.mjs";
import {readEvidence} from "../../scripts/lib/tbrain-store.mjs";

const [base,host,port,option]=process.argv.slice(2);
assert.ok(!option || option==="--preview");
const preview=option==="--preview";
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535);
const control=await import(pathToFileURL(base+"/scripts/lib/archive-explore.mjs"));
const db=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
await db.connect();
try {
  await db.query("begin isolation level repeatable read read only");
  assert.equal((await db.query("select count(*) n from brain_dev.evidence")).rows[0].n,"10000000");
  for (const width of [1,4,10,40]) {
    const per=40/width,times=[[[],[]],[[],[]]],bytes=[0,0];
    let checked=0;
    for (let i=0;i<30;i++) {
      const inputs=Array.from({length:width},(_,j)=>"hit"+(1000031+7100*(i*width+j)));
      const {rows}=await db.query("select episode_id from brain_dev.evidence where id=any(array(select md5(k)::uuid from unnest($1::text[]) k)) order by id",[inputs]);
      const episode_ids=rows.map(r=>r.episode_id);
      assert.equal(new Set(episode_ids).size,width);
      const fixed=episode_ids.map(episode_id=>({episode_id,mode:"browse",limit:per}));
      const shared=width===1 ? [{...fixed[0]}] : [{mode:"browse",episode_ids,limit:40}];
      // Compare identical shared requests for the preview-only change.
      const previous=preview ? structuredClone(shared) : fixed;
      const seen=new Set();
      const returned=episode_ids.map(()=>[]);
      for (const [page,pair] of times.entries()) {
        const results=[[],[]];
        for (const arm of (i+page)%2 ? [0,1] : [1,0]) {
          const branches=arm ? shared : previous;
          const explore=arm ? exploreArchive : control.exploreArchive;
          let ms=0;
          for (let j=0;j<branches.length;j+=8) {
            const searches=branches.slice(j,j+8);
            const request=preview ? {searches,preview_chars:128} : {view:"cited",text_limit:1600,searches};
            const before=db.connection.stream.bytesRead;
            const start=performance.now();
            const response=await explore(db,"brain_dev",request);
            ms+=performance.now()-start;
            bytes[arm]+=db.connection.stream.bytesRead-before;
            for (const [k,{matches,next_offset}] of response.pages.entries()) {
              assert.equal(next_offset,(page+1)*searches[k].limit);
              searches[k].offset=next_offset;
              for (const n of matches) {
                const p=response.passages[n];
                results[arm].push(preview ? p : {...p,episode:response.episodes[p.episode]});
              }
            }
          }
          pair[arm].push(ms);
        }
        assert.equal(results[1].length,40);
        for (const [j,p] of results[1].entries()) {
          assert.deepEqual(p,results[0][preview ? j : j%width*per+Math.floor(j/width)]);
          assert.equal(preview ? p.episode_id : p.episode.episode_id,episode_ids[j%width]);
          assert.ok(!seen.has(p.id));
          seen.add(p.id);
          returned[j%width].push(p.id);
          const {evidence}=await readEvidence(db,"brain_dev",{id:p.id,context:0});
          assert.equal(evidence.id,p.id);
          assert.equal(evidence.text,p.text);
          assert.equal(evidence.role,p.role);
          checked++;
        }
      }
      const {rows:source}=await db.query(`select s.id,array(
        select id from brain_dev.evidence where episode_id=s.id order by start_offset,id limit $2
      ) ids from unnest($1::uuid[]) with ordinality s(id,pos) order by pos`,[episode_ids,per*2]);
      assert.deepEqual(returned,source.map(r=>r.ids));
    }
    const pages=times.map(pair=>pair.map(ms=>{
      ms.sort((a,b)=>a-b);
      return {p50:+ms[14].toFixed(3),p95:+ms[28].toFixed(3)};
    }));
    console.log(JSON.stringify({width,checked,pages,...(preview && {bytes})}));
  }
  await db.query("commit");
} finally {await db.end();}
