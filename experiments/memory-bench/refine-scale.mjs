// Only for the disposable ten-million-passage fixture.
import assert from "node:assert/strict";
import {Client} from "pg";
import {readEvidence,searchArchive} from "../../scripts/lib/tbrain-store.mjs";

const [host,port]=process.argv.slice(2);
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535);
const client=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
await client.connect();
try {
  assert.equal((await client.query("select count(*) as n from brain_dev.evidence")).rows[0].n,"10000000");
  const timings=[[],[]];
  let opened=0;
  for (let i=0;i<40;i++) {
    const terms=Array.from({length:12},(_,j)=>"item"+(1000021+15000*(i*12+j)));
    const query=terms.join(" ");
    const search=options=>searchArchive(client,"brain_dev",{mode:"episodes",query,limit:6,...options});
    const {hits}=await search({limit:12});
    const seen=hits.slice(0,6).map(h=>h.episode_id);
    assert.equal(hits.length,12);
    for (const arm of i%2?[0,1]:[1,0]) {
      const start=performance.now();
      const page=await search(arm?{exclude_episode_ids:seen}:{offset:6});
      timings[arm].push(performance.now()-start);
      assert.deepEqual(page.hits,hits.slice(6));
      assert.equal(page.next_offset,null);
      for (const hit of page.hits) {
        const {evidence}=await readEvidence(client,"brain_dev",{...hit.read.arguments,context:0});
        assert.equal(evidence.text,hit.text);
        assert.ok(terms.includes(hit.text.split(" ").at(-1)));
        opened++;
      }
    }
  }
  const [offset,excluded]=timings.map(a=>{
    a.sort((x,y)=>x-y);
    return {p50_ms:+a[19].toFixed(2),p95_ms:+a[37].toFixed(2)};
  });
  console.log(JSON.stringify({opened,offset,excluded}));
} finally {await client.end();}
