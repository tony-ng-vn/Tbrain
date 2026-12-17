// Run only against the disposable ten-million-passage fixture.
import assert from "node:assert/strict";
import { Client } from "pg";
import { readEvidence, searchArchive } from "../../scripts/lib/tbrain-store.mjs";

const [host,port]=process.argv.slice(2);
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535);
const client=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
await client.connect();
try {
  await client.query("begin isolation level repeatable read read only");
  assert.equal((await client.query("select count(*) as n from brain_dev.evidence")).rows[0].n,"10000000");
  const fail=()=>assert.fail("Unexpected model call");
  for (let i=0;i<20;i++) {
    const query="item"+(1000000+441391*i);
    const start=performance.now();
    const page=await searchArchive(client,"brain_dev",{query,mode:"exact",limit:5},{embedQuery:fail,scorePassages:fail});
    const ms=performance.now()-start;
    assert.equal(page.hits.length,1);
    const [hit]=page.hits;
    assert.equal(page.next_offset,null);
    assert.ok(hit.text.includes(query));
    const read=await readEvidence(client,"brain_dev",{...hit.read.arguments,context:0});
    assert.equal(read.evidence.id,hit.id);
    assert.equal(read.evidence.text,hit.text);
    console.log(JSON.stringify({i,ms}));
  }
  await client.query("rollback");
} finally {
  await client.end();
}
