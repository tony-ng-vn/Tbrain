import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { importTransfer, searchArchive } from "../scripts/lib/tbrain-store.mjs";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";

test("the optional user index preserves portable and legacy attribution across new writes",async t=>{
  const {client,url}=await isolatedDatabase(t);
  const install=(schema="brain_dev")=>execFileSync(process.execPath,["scripts/user-search-migrate.mjs"],{
    env:{...process.env,DATABASE_URL:url,BRAIN_SCHEMA:schema},encoding:"utf8",stdio:"pipe",
  });
  const source=randomUUID(),episode=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Synthetic')",[source]);
  await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'Synthetic')",[episode,source]);
  const insert=async(speaker,pos)=>(await client.query(`insert into brain_dev.evidence(episode_id,speaker,quote,start_offset,end_offset)
    values($1,$2,'quartz',$3::int,$3::int+6) returning id`,[episode,speaker,pos])).rows[0].id;
  const legacy=await insert("tony",0);
  // An unlinked user label is insufficient to establish a legacy user role.
  const unknown=await insert("user",10);
  const assistant=await insert("assistant",20);
  const read=(mode,role)=>searchArchive(client,"brain_dev",{query:"quartz",mode,role,limit:10},
    {embedQuery:async()=>[1,...Array(767).fill(0)]});
  const modes=["literal","episodes","hybrid","blend","passages"];
  const before=[];
  for (const mode of modes) before.push(await read(mode,"user"));
  assert.throws(()=>install("public"),e=>/requires --authorize-production/.test(e.stderr));
  assert.throws(()=>install("other"),e=>/Use public or brain_dev/.test(e.stderr));
  for (let i=0;i<2;i++) assert.deepEqual(JSON.parse(install()),{state:"migrated",schema:"brain_dev"});
  const {rows}=await client.query(`select schemaname,indexdef from pg_indexes where indexname='evidence_user_fts_idx'`);
  assert.equal(rows.length,1);
  assert.equal(rows[0].schemaname,"brain_dev");
  assert.match(rows[0].indexdef,/USING gin \(fts\).*fts IS NOT NULL.*speaker.*'tony'.*'user'/);
  for (const [i,mode] of modes.entries()) {
    assert.deepEqual(await read(mode,"user"),before[i]);
    assert.deepEqual(before[i].hits.map(h=>h.id),[legacy]);
  }
  const packet=fixture({source_id:source,reflection:null,messages:[
    {id:"a",role:"user",speaker:"assistant",text:"quartz",at:null,fidelity:"verbatim"},
    {id:"b",role:"assistant",speaker:"tony",text:"quartz",at:null,fidelity:"verbatim"},
  ]});
  const saved=await importTransfer(client,"brain_dev",packet,{authorized:true,allowedSourceIds:[source]});
  for (const mode of modes) {
    for (const [role,expected] of [["user",[legacy,saved.evidence_ids[0]]],["assistant",[assistant,saved.evidence_ids[1]]],["unknown",[unknown]]]) {
      const page=await read(mode,role);
      assert.deepEqual(page.hits.map(h=>h.id).sort(),expected.sort());
      assert.ok(page.hits.every(h=>h.role===role));
    }
  }
});

test("the optional exact index preserves matches crossing the trigram prefix",async t=>{
  const {client,url}=await isolatedDatabase(t);
  const install=schema=>execFileSync(process.execPath,["scripts/exact-search-migrate.mjs"],{
    env:{...process.env,DATABASE_URL:url,BRAIN_SCHEMA:schema},encoding:"utf8",stdio:"pipe",
  });
  assert.throws(()=>install("public"),e=>/requires --authorize-production/.test(e.stderr));
  const source=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Synthetic')",[source]);
  const query="A_!%\\alpha";
  const texts=[query,"x".repeat(1999)+query,"x".repeat(3000)+query,"A0!ok\\alpha"];
  const ids=[];
  for (const [i,raw] of texts.entries()) {
    const episode=randomUUID();
    await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,$3)",[episode,source,raw]);
    const {rows:[row]}=await client.query(`insert into brain_dev.evidence(id,episode_id,speaker,quote,start_offset,end_offset)
      values(md5($1)::uuid,$2,'assistant',$3,0,$4) returning id`,[String(i),episode,raw,raw.length]);
    ids.push(row.id);
  }
  const search=()=>searchArchive(client,"brain_dev",{mode:"exact",query});
  const before=await search();
  assert.deepEqual(before.hits.map(h=>h.id),ids.slice(0,3).sort());
  for (let i=0;i<2;i++) assert.equal(JSON.parse(install("brain_dev")).state,"migrated");
  const {rows}=await client.query("select indexdef from pg_indexes where schemaname='brain_dev' and indexname='evidence_long_quote_idx'");
  assert.match(rows[0].indexdef,/octet_length\(quote\) > 2000/);
  assert.deepEqual(await search(),before);
  const {readEvidence}=await import("../scripts/lib/tbrain-store.mjs");
  for (const hit of before.hits) {
    assert.equal((await readEvidence(client,"brain_dev",hit.read.arguments)).evidence.text,hit.text);
  }
  await assert.rejects(readEvidence(client,"brain_dev",{id:"bad-id"}));
});
