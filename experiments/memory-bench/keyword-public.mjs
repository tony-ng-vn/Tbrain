// Combine public histories for a physical index test only. No QA labels.
import assert from "node:assert/strict";
import {seedSessions} from "./public-sessions.mjs";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {createTbrainTestDatabase} from "../../tests/helpers/tbrain-database.mjs";
import * as current from "../../scripts/lib/tbrain-store.mjs";

const [file,checkout]=process.argv.slice(2);
const previous=await import(pathToFileURL(resolve(checkout,"scripts/lib/tbrain-store.mjs")));
const compact=process.env.TBRAIN_COMPACT_KEYWORDS==="1";
const {client,close}=await createTbrainTestDatabase();
try {
  await client.query("drop index brain_dev.evidence_quote_trgm_idx");
  const passages=await seedSessions(client,file,{batch:compact ? 1 : 0});
  const queries="time work visit trip book family need first last week new bought concert coffee paint wedding device travel friend weekend".split(" ");
  for (const installed of compact?[true]:[false,true]) {
    if (installed) {
      await client.query("begin");
      for (const name of compact?["keyword-search","compact-keyword"]:["keyword-search"]) {
        const sql=readFileSync(new URL(`../../scripts/${name}.sql`,import.meta.url),"utf8");
        const start=performance.now();
        await client.query(sql);
        console.log(JSON.stringify({name,build_ms:+(performance.now()-start).toFixed(2)}));
      }
      await client.query("commit");
      console.log(JSON.stringify({passages:passages.length,...(await client.query(`select
        pg_relation_size('brain_dev.evidence_fts_idx') main_bytes,
        pg_relation_size(to_regclass('brain_dev.evidence_compact_keyword_idx')) compact_bytes,
        pg_relation_size('brain_dev.evidence_keyword_fts_idx') added_bytes`)).rows[0]}));
    }
    for (const mode of ["literal","messages","episodes"]) {
      const times=[[],[]];
      let checked=0;
      for (const [i,query] of queries.entries()) {
        const arms=[];
        for (const k of i%2?[0,1]:[1,0]) {
          const start=performance.now();
          arms[k]=await (k?current:previous).searchArchive(client,"brain_dev",{mode,query,limit:10});
          times[k].push(performance.now()-start);
        }
        assert.deepEqual(arms[1],arms[0]);
        for (const hit of arms[1].hits) {
          const {evidence}=await current.readEvidence(client,"brain_dev",{...hit.read.arguments,context:0,text_limit:4000});
          assert.equal(evidence.text,hit.text);
          assert.equal(evidence.id,hit.id);
          assert.equal(evidence.role,hit.role);
          checked++;
        }
      }
      const [base,candidate]=times.map(a=>+a.sort((x,y)=>x-y)[9].toFixed(2));
      console.log(JSON.stringify({mode,installed,base,candidate,checked}));
    }
  }
} finally {await close();}
