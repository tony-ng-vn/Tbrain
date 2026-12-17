// Check that a case restriction still lets the question rank the results.
// This is a coverage and citation test, not a latency comparison.
import assert from "node:assert/strict";
import {Client} from "pg";
import {searchArchive,readEvidence} from "../../scripts/lib/tbrain-store.mjs";

const [host,port]=process.argv.slice(2);
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535);
const db=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
await db.connect();
try {
  const {rows:[{n}]}=await db.query("select count(*) n from brain_dev.evidence");
  assert.equal(n,"10000000");
  for (const mode of ["messages","episodes"]) {
    const counts={mode,post:0,filtered:0,literal:0,verified:0};
    for (let i=0;i<20;i++) {
      const id=12361+i*373,topic="topic"+id%1000,track="track"+id%10000;
      const a="case"+id,b="case"+(id+1000);
      const options={mode,query:topic+" "+track,limit:10};
      const broad=await searchArchive(db,"brain_dev",options);
      const filtered=await searchArchive(db,"brain_dev",{...options,keyword_filter:a+" OR "+b});
      const distributed=[topic,track].flatMap(term=>[a,b].map(c=>term+" "+c)).join(" OR ");
      const literal=await searchArchive(db,"brain_dev",{mode:"literal",query:distributed,limit:10});
      for (const [key,page] of Object.entries({post:broad,filtered,literal})) {
        assert.equal(page.hits.length,10);
        for (const hit of page.hits) {
          const words=hit.text.split(" ");
          assert.ok(words.includes(topic));
          if (key!=="post") assert.ok(words.includes(a) || words.includes(b));
          if (words.includes(a) && words.includes(track)) counts[key]++;
          const {evidence}=await readEvidence(db,"brain_dev",{...hit.read.arguments,context:0});
          assert.equal(evidence.id,hit.id);
          assert.equal(evidence.text,hit.text);
          assert.equal(evidence.role,hit.role);
          counts.verified++;
        }
      }
    }
    console.log(JSON.stringify(counts));
  }
} finally {await db.end();}
