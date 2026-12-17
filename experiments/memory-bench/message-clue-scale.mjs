// Compare unscoped multi-term questions on the synthetic 10M fixture.
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {Client} from "pg";
import {searchArchive,readEvidence} from "../../scripts/lib/tbrain-store.mjs";
const [base,host,port]=process.argv.slice(2);
const control=await import(pathToFileURL(base+"/scripts/lib/tbrain-store.mjs"));
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535);
const db=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
await db.connect();
try {
  await db.query("begin isolation level repeatable read read only");
  assert.equal((await db.query("select count(*) n from brain_dev.evidence")).rows[0].n,"10000000");
  for (const reverse of [false,true]) {
    const times=[[],[]];
    let checked=0,faster=0;
    for (let i=0;i<30;i++) {
      const n=1000121+51773*i;
      const query="topic"+n%1000+" track"+n%10000+" item"+n;
      const pages=[];
      for (const arm of i%2===Number(reverse)?[0,1]:[1,0]) {
        const search=arm?searchArchive:control.searchArchive;
        const start=performance.now();
        const page=await search(db,"brain_dev",{query,mode:"messages",view:"compact",limit:10});
        times[arm].push(performance.now()-start);
        pages[arm]=page;
      }
      if (times[1][i]<times[0][i]) faster++;
      for (const {hits,next_offset} of pages) {
        assert.equal(next_offset,10);
        assert.equal(hits.length,10);
        assert.ok(hits[0].text.split(" ").includes("item"+n));
        for (const hit of hits) {
          assert.ok(hit.text.split(" ").includes("track"+n%10000));
          const {evidence}=await readEvidence(db,"brain_dev",{id:hit.id,context:0});
          assert.equal(evidence.id,hit.id);
          assert.equal(evidence.episode_id,hit.episode_id);
          assert.equal(evidence.text,hit.text);
          checked++;
        }
      }
    }
    const stats=times.map(ms=>{
      ms.sort((a,b)=>a-b);
      return {p50:+ms[14].toFixed(3),p95:+ms[28].toFixed(3)};
    });
    console.log(JSON.stringify({reverse,checked,faster,control:stats[0],candidate:stats[1]}));
  }
  await db.query("commit");
} finally {await db.end();}
