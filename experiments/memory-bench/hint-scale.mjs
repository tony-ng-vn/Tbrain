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
  for (const mode of ["episodes","messages"]) {
    const timings=[[],[]],correct=[0,0];
    for (let i=0;i<100;i++) {
      const n=1000021+81000*i;
      const {rows:[source]}=await client.query(
        "select id,episode_id,quote from brain_dev.evidence where id=md5($1)::uuid",["hit"+n]);
      for (const arm of i%2?[1,0]:[0,1]) {
        const options=arm ? {query:"project",hints:"item"+n} : {query:"project item"+n};
        const start=performance.now();
        const {hits:[hit]}=await searchArchive(client,"brain_dev",{mode,...options,episode_id:source.episode_id,limit:1});
        timings[arm].push(performance.now()-start);
        if (hit.id===source.id) correct[arm]++;
        assert.equal(hit.episode_id,source.episode_id);
        if (hit.id===source.id) assert.equal(hit.text,source.quote);
        const {evidence}=await readEvidence(client,"brain_dev",{...hit.read.arguments,context:0});
        assert.equal(evidence.text,hit.text);
      }
    }
    const [appended,hinted]=timings.map(a=>{
      a.sort((x,y)=>x-y);
      return {p50_ms:+a[49].toFixed(2),p95_ms:+a[94].toFixed(2)};
    });
    console.log(JSON.stringify({mode,checked:200,correct,appended,hinted}));
  }
} finally {await client.end();}
