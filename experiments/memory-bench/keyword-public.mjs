// Combine public histories for a physical index test only. No QA labels.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {createTbrainTestDatabase} from "../../tests/helpers/tbrain-database.mjs";
import * as current from "../../scripts/lib/tbrain-store.mjs";

const [file,checkout]=process.argv.slice(2);
const previous=await import(pathToFileURL(resolve(checkout,"scripts/lib/tbrain-store.mjs")));
const bytes=readFileSync(file);
assert.equal(createHash("sha256").update(bytes).digest("hex"),
  "d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442");
const compact=process.env.TBRAIN_COMPACT_KEYWORDS==="1";
const sessions=new Map();
for (const row of JSON.parse(bytes)) {
  for (const [i,turns] of row.haystack_sessions.entries()) sessions.set(row.haystack_session_ids[i],turns);
  if (sessions.size>=(compact?4000:2000)) break;
}
const selected=[...sessions].slice(compact?2000:0,compact?4000:2000);
assert.equal(selected.length,2000);
const {client,close}=await createTbrainTestDatabase();
try {
  await client.query("set search_path=brain_dev,public");
  const {rows:[source]}=await client.query("insert into brain_dev.sources(kind,label) values('codex_session','Public fixture') returning id");
  const passages=[];
  for (const [id,turns] of selected) {
    let start=0;
    for (const {role,content} of turns) {
      if (content.trim()) passages.push({id,start,stop:start+content.length,content,speaker:role==="user"?"tony":role});
      start+=content.length+1;
    }
  }
  await client.query(`insert into brain_dev.episodes(id,source_id,raw)
    select md5(key)::uuid,$1,'Public fixture' from unnest($2::text[]) k(key)`,
  [source.id,selected.map(([id])=>id)]);
  await client.query("drop index brain_dev.evidence_quote_trgm_idx");
  for (let i=0;i<passages.length;i+=1000) {
    await client.query(`insert into brain_dev.evidence(id,episode_id,start_offset,end_offset,quote,speaker)
      select md5(id||':'||start)::uuid,md5(id)::uuid,start,stop,content,speaker
      from jsonb_to_recordset($1) p(id text,start integer,stop integer,content text,speaker text)`,
    [JSON.stringify(passages.slice(i,i+1000))]);
  }
  await client.query("analyze brain_dev.evidence");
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
