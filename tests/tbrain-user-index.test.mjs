import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { archiveStatus, importTransfer, searchArchive } from "../scripts/lib/tbrain-store.mjs";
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
  const read=(mode,role)=>searchArchive(client,"brain_dev",{query:"quartz",mode,role,limit:10});
  const modes=["literal","episodes","exact"];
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

test("fresh archives have both exact indexes and populated archives keep explicit upgrades",async t=>{
  const {client,url}=await isolatedDatabase(t);
  const install=schema=>execFileSync(process.execPath,["scripts/exact-search-migrate.mjs"],{
    env:{...process.env,DATABASE_URL:url,BRAIN_SCHEMA:schema},encoding:"utf8",stdio:"pipe",
  });
  assert.throws(()=>install("public"),e=>/requires --authorize-production/.test(e.stderr));
  const source=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Synthetic')",[source]);
  const status=async()=> (await archiveStatus(client,"brain_dev")).exact_search_indexes;
  const both={quote_prefix:true,long_quotes:true};
  assert.deepEqual(await status(),both);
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
  // Simulate a populated installation created before the default changed.
  await client.query("drop index brain_dev.evidence_long_quote_idx");
  const {readFile}=await import("node:fs/promises");
  await client.query("begin; set local search_path=brain_dev,public");
  await client.query(await readFile(new URL("../scripts/schema.sql",import.meta.url),"utf8"));
  await client.query("commit");
  assert.deepEqual(await status(),{quote_prefix:true,long_quotes:false});
  assert.deepEqual(await search(),before);
  for (let i=0;i<2;i++) assert.equal(JSON.parse(install("brain_dev")).state,"migrated");
  const {rows}=await client.query("select indexdef from pg_indexes where schemaname='brain_dev' and indexname='evidence_long_quote_idx'");
  assert.deepEqual(await status(),both);
  assert.match(rows[0].indexdef,/octet_length\(quote\) > 2000/);
  assert.deepEqual(await search(),before);
  const {readEvidence}=await import("../scripts/lib/tbrain-store.mjs");
  for (const hit of before.hits) {
    assert.equal((await readEvidence(client,"brain_dev",hit.read.arguments)).evidence.text,hit.text);
  }
  await assert.rejects(readEvidence(client,"brain_dev",{id:"bad-id"}));
});

test("the optional keyword index preserves winners beyond the ID cutoff and falls back on short pages",async t=>{
  const {client,url}=await isolatedDatabase(t);
  const install=schema=>execFileSync(process.execPath,["scripts/keyword-search-migrate.mjs"],{
    env:{...process.env,DATABASE_URL:url,BRAIN_SCHEMA:schema},encoding:"utf8",stdio:"pipe",
  });
  const source=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Synthetic')",[source]);
  // 520 low IDs tie for one occurrence. A repeated match must still win
  // even with the greatest ID, and a shorter prefix must not hide later IDs.
  await client.query(`with docs as (
    insert into brain_dev.episodes(id,source_id,raw)
    select md5('episode'||i)::uuid,$1,i::text from generate_series(1,550) i returning id,raw::int i
  )
  insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset)
    select ((case when i<=520 then '0' else 'f' end)||lpad(i::text,31,'0'))::uuid,id,
      case when i=550 then 'quartz quartz quartz garnet'
           when i<=510 or i>520 then 'quartz garnet' else 'quartz' end,
      'tony',0,30 from docs`,[source]);
  const queries=[];
  for (const mode of ["literal","messages","episodes"]) {
    for (const query of ["quartz","garnet","a quartz","quartz garnet","missing"]) {
      queries.push({query,mode,limit:5},{query,mode,limit:5,offset:510});
    }
  }
  const read=async()=>{
    const pages=[];
    for (const q of queries) pages.push(await searchArchive(client,"brain_dev",q));
    return pages;
  };
  const before=await read();
  const winner=before[0].hits[0];
  assert.equal(winner.text,"quartz quartz quartz garnet");
  assert.throws(()=>install("public"),e=>/requires --authorize-production/.test(e.stderr));
  for (let i=0;i<2;i++) assert.equal(JSON.parse(install("brain_dev")).state,"migrated");
  assert.equal((await client.query("select to_regclass('brain_dev.evidence_keyword_fts_idx') is not null ok")).rows[0].ok,true);
  assert.deepEqual(await read(),before);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[winner.id]);
  const after=await read();
  assert.ok(after.every(page=>page.hits.every(h=>h.id!==winner.id)));
  assert.equal(after[3].hits.length,5);
  assert.ok(after[3].hits.every(h=>h.id.startsWith("f")));
  // A new high-ID passage repeats a stem with different surface forms.
  await client.query(`insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset)
    values('ffffffff-ffff-ffff-ffff-ffffffffffff',$1,'garnet garnets','tony',32,46)`,[winner.episode_id]);
  const updated=await searchArchive(client,"brain_dev",{query:"garnets",limit:2});
  assert.equal(updated.hits[0].text,"garnet garnets");
  assert.equal(updated.next_offset,2);
});

test("compact keyword indexing preserves the original page and grouped results",async t=>{
  const {client,url}=await isolatedDatabase(t);
  const install=schema=>execFileSync(process.execPath,["scripts/compact-keyword-migrate.mjs"],{
    env:{...process.env,DATABASE_URL:url,BRAIN_SCHEMA:schema},encoding:"utf8",stdio:"pipe",
  });
  const source=randomUUID(),episode=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Synthetic')",[source]);
  await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'Synthetic')",[episode,source]);
  await client.query(`insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset)
    select ((case when i<=520 then '0' else 'f' end)||lpad(i::text,31,'0'))::uuid,$1,
      case when i=530 then 'garden gardens garden' else 'garden tree tree' end,
      'tony',i*30,i*30+21 from generate_series(1,530) i`,[episode]);
  const searches=["literal","episodes","messages"].map(mode=>({mode,query:"garden",limit:5}));
  const {exploreArchive}=await import("../scripts/lib/archive-explore.mjs");
  const read=async db=>{
    const pages=[await exploreArchive(db,"brain_dev",{searches})];
    for (const search of searches) pages.push(await searchArchive(db,"brain_dev",search));
    return pages;
  };
  const baseline=await read(client);
  const previous=process.env.TBRAIN_COMPACT_KEYWORDS;
  t.after(()=>{
    if (previous===undefined) delete process.env.TBRAIN_COMPACT_KEYWORDS;
    else process.env.TBRAIN_COMPACT_KEYWORDS=previous;
  });
  process.env.TBRAIN_COMPACT_KEYWORDS="1";
  await client.query("begin");
  try { assert.deepEqual(await read(client),baseline); }
  finally { await client.query("rollback"); }
  assert.equal(baseline[1].hits[0].text,"garden gardens garden");
  assert.throws(()=>install("public"),e=>/requires --authorize-production/.test(e.stderr));
  for(let i=0;i<2;i++) assert.equal(JSON.parse(install("brain_dev")).state,"migrated");
  const {rows:[terms]}=await client.query(`select
      brain_dev.keyword_terms_v1('ffffffff-ffff-ffff-ffff-ffffffffffff', 'one:1 two:2,3 three:4B'::tsvector)::text high,
      brain_dev.keyword_terms_v1('00000000-0000-0000-0000-000000000000', 'one:1 two:2,3 three:4B'::tsvector)::text low`);
  assert.deepEqual(terms,{high:"'three' 'two'",low:"'one' 'three' 'two'"});
  const statements=[];
  const db={query(sql,params){statements.push(sql);return client.query(sql,params);}};
  assert.deepEqual(await read(db),baseline);
  assert.equal(statements.filter(s=>s.includes("keyword_terms_v1(e.id,e.fts)")).length,4);
  assert.equal(statements.filter(s=>s.includes("to_regprocedure")).length,1);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[baseline[1].hits[0].id]);
  const insert=await client.query(`insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset)
    values('ffffffff-ffff-ffff-ffff-ffffffffffff',$1,'garden gardens','tony',20000,20014) returning id`,[episode]);
  const next=await read(db);
  assert.equal(next[1].hits[0].id,insert.rows[0].id);
  assert.deepEqual(next,await read(client));
  statements.length=0;
  await searchArchive(db,"brain_dev",{mode:"literal",query:"garden",episode_id:episode});
  await searchArchive(db,"brain_dev",{mode:"exact",query:"garden"});
  assert.ok(statements.every(s=>!s.includes("keyword_terms_v1")));
});
