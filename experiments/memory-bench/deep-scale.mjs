// Exercise deep, unscoped searches and single-hit controls on synthetic data.
import assert from "node:assert/strict";
import {Client} from "pg";
import {readEvidence} from "../../scripts/lib/tbrain-store.mjs";
import {compareDepth,summarizeDepth} from "./deep-pages.mjs";

const [host,port,order]=process.argv.slice(2);
assert.ok(!order || order==="--reverse");
assert.ok(host?.startsWith("/") && +port>0 && +port<=65535);
const db=new Client({host,port:+port,database:"tbrain_ten_million",
  options:"-c search_path=brain_dev,public -c statement_timeout=30000 -c default_transaction_read_only=on"});
await db.connect();
try {
  await db.query("begin isolation level repeatable read read only");
  assert.equal((await db.query("select count(*) n from brain_dev.evidence")).rows[0].n,"10000000");
  for (const mode of ["episodes","messages","literal","exact"]) {
    for (const kind of ["topic","item"]) {
      const rows=[];
      for (let i=0;i<20;i++) {
        // Three digits avoid shorter substring prefixes in exact mode.
        const query=kind+(kind==="topic" ? 100+(37*i)%900 : 1000021+51000*i);
        const pair=await compareDepth(db,{mode,query},i+(order?1:0),async hit=>{
          assert.ok(hit.text.split(" ").includes(query));
          const {evidence}=await readEvidence(db,"brain_dev",{id:hit.id,context:0});
          assert.equal(evidence.id,hit.id);
          assert.equal(evidence.episode_id,hit.episode_id);
          assert.equal(evidence.role,hit.role);
          assert.equal(evidence.text,hit.text);
          return hit.id;
        });
        assert.equal(pair.positions.length,kind==="topic"?40:1);
        rows.push(pair);
      }
      console.log(JSON.stringify({mode,kind,...summarizeDepth(rows)}));
    }
  }
  await db.query("commit");
} finally {await db.end();}
