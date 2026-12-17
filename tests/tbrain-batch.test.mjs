import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
import { importTransfer, readArchive, readEvidence, readReceipt, searchArchive } from "../scripts/lib/tbrain-store.mjs";

async function setup(t, count) {
  const db = await isolatedDatabase(t);
  const source = (await db.client.query("insert into brain_dev.sources(kind,label) values('archive_test',$1) returning id", [randomUUID()])).rows[0];
  const packet = fixture({ source_id: source.id, reflection: null,
    messages: Array.from({ length: count }, (_, i) => ({ id: `message-${i}`, role: i % 2 ? "assistant" : "user",
      speaker: i % 2 ? null : "Synthetic speaker", text: `Synthetic archive message ${i}`,
      at: i % 3 ? null : "2026-09-24T00:00:00.000Z", fidelity: "verbatim" })) });
  return { db, packet, options: { authorized: true, allowedSourceIds: [source.id] } };
}

test("500 portable archive messages commit with at most eight database calls", async t => {
  const { db, packet, options } = await setup(t, 500);
  let calls = 0;
  const measured = { query: (...args) => { calls++; return db.client.query(...args); } };
  const start = performance.now();
  const saved = await importTransfer(measured, "brain_dev", packet, options);
  t.diagnostic(JSON.stringify({ messages: 500, databaseCalls: calls, localElapsedMs: Number((performance.now() - start).toFixed(2)) }));
  assert.equal(saved.message_count, 500);
  const rows = (await db.client.query("select m.ordinal,v.id,v.quote,v.speaker,v.occurred_at from brain_dev.archive_messages m join brain_dev.evidence v on v.id=m.evidence_id where m.archive_id=$1 order by m.ordinal", [saved.id])).rows;
  assert.deepEqual(rows.map(row => row.id), saved.evidence_ids);
  for (let i = 0; i < rows.length; i++) {
    assert.equal(rows[i].ordinal, i);
    assert.equal(rows[i].quote, packet.messages[i].text);
    assert.equal(rows[i].speaker, packet.messages[i].role);
    assert.equal(rows[i].occurred_at?.toISOString() ?? null, packet.messages[i].at);
  }
  const read = await readArchive(db.client, "brain_dev", { id: saved.id, offset: 490, limit: 10 });
  assert.deepEqual(read.messages.map(message => message.text), packet.messages.slice(490).map(message => message.text));
  assert.deepEqual(read.messages.map(message => message.evidence_id), saved.evidence_ids.slice(490));
  assert.equal((await readReceipt(db.client, "brain_dev", saved.id)).digest, saved.digest);
  assert.equal((await importTransfer(db.client, "brain_dev", packet, options)).id, saved.id);
  assert.ok(calls <= 8, `archive used ${calls} database round trips`);
});

test("archive association failure rolls back every earlier evidence batch and receipt", async t => {
  const { db, packet, options } = await setup(t, 1201);
  await db.client.query("alter table brain_dev.archive_messages add constraint reject_fixture check (ordinal <> 1200)");
  let evidenceWritten = 0;
  const measured = { query: async (...args) => {
    const result = await db.client.query(...args);
    if (/insert into .*evidence\b/i.test(args[0])) evidenceWritten += result.rowCount;
    return result;
  } };
  await assert.rejects(importTransfer(measured, "brain_dev", packet, options), error => error.code === "23514");
  assert.equal(evidenceWritten, 1201);
  for (const table of ["episodes", "evidence", "archive_records", "archive_messages"]) {
    assert.equal((await db.client.query(`select count(*)::int n from brain_dev.${table}`)).rows[0].n, 0);
  }
});

test("one archive page does not transfer unrelated messages or the original export", async t => {
  const { db, packet, options } = await setup(t, 500);
  packet.coverage.kind = "source_export";
  packet.original = { media_type: "text/plain", text: "private original ".repeat(64000) };
  const saved = await importTransfer(db.client, "brain_dev", packet, options);
  let bytes = 0;
  const measured = { query: async (...args) => {
    const result = await db.client.query(...args);
    bytes += Buffer.byteLength(JSON.stringify(result.rows));
    return result;
  } };
  const page = await readArchive(measured, "brain_dev", { id: saved.episode_id, offset: 497, limit: 2 });
  assert.equal(page.original_available, true);
  assert.equal(page.next_offset, 499);
  assert.equal(page.total_messages, 500);
  assert.deepEqual(page.messages.map(row => row.evidence_id), saved.evidence_ids.slice(497, 499));
  assert.deepEqual(page.messages.map(row => row.text), packet.messages.slice(497, 499).map(row => row.text));
  assert.ok(bytes < 5000, `read downloaded ${bytes} bytes`);
  const last = await readArchive(db.client, "brain_dev", { id: saved.id, offset: page.next_offset, limit: 2 });
  assert.equal(last.next_offset, null);
  assert.deepEqual(last.messages.map(row => row.ordinal), [499]);
  const beyond = await readArchive(db.client, "brain_dev", { id: saved.id, offset: 501, limit: 2 });
  assert.deepEqual(beyond.messages, []);
});

test("search applies role and source filters before paging and preserves message attribution", async t => {
  const { db, packet, options } = await setup(t, 52);
  const saved = await importTransfer(db.client, "brain_dev", packet, options);
  const query = { query: "synthetic", source_id: packet.source_id, role: "user", limit: 10 };
  const seen = [];
  let offset = 0;
  do {
    const page = await searchArchive(db.client, "brain_dev", { ...query, offset });
    for (const hit of page.hits) {
      const message = packet.messages[hit.ordinal];
      assert.equal(hit.id, saved.evidence_ids[hit.ordinal]);
      assert.equal(hit.speaker, message.speaker);
      assert.equal(hit.text, message.text);
      assert.equal(hit.role, "user");
      assert.equal(hit.at, message.at);
      seen.push(hit.id);
    }
    offset = page.next_offset;
  } while (offset !== null);
  assert.deepEqual(seen, saved.evidence_ids.filter((_, i) => i % 2 === 0).sort());
  const absent = await searchArchive(db.client, "brain_dev", { ...query, source_id: randomUUID() });
  assert.equal(absent.state, "no_matches");
});

test("role search and context reads keep long message text out of attribution metadata", async t => {
  const { db, packet, options } = await setup(t, 2);
  packet.messages[0].text = "Pottery " + "clay ".repeat(12000);
  packet.messages[0].speaker = "assistant";
  const saved = await importTransfer(db.client, "brain_dev", packet, options);
  const metadata = [];
  const measured = { async query(sql, args) {
    const result = await db.client.query(sql, args);
    for (const row of result.rows) if (row.message) metadata.push(row.message);
    return result;
  } };
  const found = await searchArchive(measured, "brain_dev", { query: "pottery", role: "user" });
  assert.equal(found.hits.length, 1);
  assert.equal(found.hits[0].speaker, "assistant");
  assert.equal(found.hits[0].role, "user");
  assert.equal(found.hits[0].text_length, packet.messages[0].text.length);
  const read = await readEvidence(measured, "brain_dev", { id: saved.evidence_ids[0], context: 0 });
  assert.equal(read.evidence.speaker, "assistant");
  assert.equal(read.evidence.role, "user");
  assert.equal(metadata.length, 2);
  const inconsistent = { async query(sql, args) {
    const result = await db.client.query(sql, args);
    result.rows[0].message.role = "assistant";
    return result;
  } };
  await assert.rejects(searchArchive(inconsistent, "brain_dev", { query: "pottery", role: "user" }),
    { code: "unavailable" });
  for (const message of metadata) assert.equal("text" in message, false);
});

test("a page with overlapping ordinals keeps attribution local to each archive", async t => {
  const { db, packet, options } = await setup(t, 4);
  const expected = new Map();
  for (const name of ["north", "south"]) {
    packet.source_key = name;
    packet.coverage.limitations = [name];
    for (const [i, message] of packet.messages.entries()) message.speaker = name + i;
    const saved = await importTransfer(db.client, "brain_dev", packet, options);
    for (const [i, id] of saved.evidence_ids.entries()) {
      expected.set(id, { archive: saved.id, ordinal: i, speaker: name + i, limitations: [name] });
    }
  }
  const page = await searchArchive(db.client, "brain_dev", { query: "synthetic" });
  assert.equal(page.hits.length, expected.size);
  for (const hit of page.hits) {
    assert.deepEqual({ archive: hit.archive_id, ordinal: hit.ordinal, speaker: hit.speaker,
      limitations: hit.coverage.limitations }, expected.get(hit.id));
    expected.delete(hit.id);
  }
  assert.equal(expected.size, 0);
});

test("projected pages and evidence match legacy reads and recover incomplete metadata", async t => {
  const { db, packet, options } = await setup(t, 12);
  const saved = await importTransfer(db.client, "brain_dev", packet, options);
  const reads = async client => [
    await readArchive(client, "brain_dev", { id: saved.id, offset: 3, limit: 4, text_offset: 2 }),
    await readEvidence(client, "brain_dev", { id: saved.evidence_ids[4], context: 2 }),
    await searchArchive(client, "brain_dev", { query: "synthetic" }),
  ];
  const legacy = { query(sql, params) {
    if (sql.includes("archive_headers")) throw Object.assign(new Error("older installation"), { code: "42P01" });
    return db.client.query(sql, params);
  } };
  const expected = await reads(legacy);
  let projected = 0;
  assert.deepEqual(await reads({ query(sql, params) {
    if (sql.includes("archive_headers")) projected++;
    return db.client.query(sql, params);
  } }), expected);
  assert.equal(projected, 3);
  const meta = await db.client.query("select message from brain_dev.archive_message_meta");
  assert.equal(meta.rowCount, 12);
  assert.ok(meta.rows.every(row => !("text" in row.message)));
  await db.client.query("delete from brain_dev.archive_message_meta where ordinal=4");
  assert.deepEqual(await reads(db.client), expected);
});

test("episode search combines separate passages, cites one and keeps filters before paging", async t => {
  const { db, packet, options } = await setup(t, 4);
  const add = async (key,texts) => {
    packet.source_key = key;
    packet.messages.forEach((m,i)=> { m.text = texts[i] ?? "unrelated"; });
    return importTransfer(db.client,"brain_dev",packet,options);
  };
  const joined = await add("joined",["clay","kiln","glaze"]);
  const repeated = await add("repeat",["clay clay clay","clay","clay clay"]);
  const cache = new Map();
  const search = extra => searchArchive(db.client,"brain_dev",{
    query:"How did the kiln glaze the clay?", mode:"episodes", ...extra,
  },{cache});
  assert.equal((await search({mode:"literal"})).hits.length,0);
  const first = await search({limit:1});
  assert.equal(first.hits[0]?.archive_id,joined.id);
  assert.equal(first.next_offset,1);
  const second = await search({limit:1,offset:first.next_offset});
  assert.equal(second.hits[0].archive_id,repeated.id);
  assert.equal(second.next_offset,null);
  const hit = first.hits[0];
  assert.equal(hit.id,joined.evidence_ids[hit.ordinal]);
  assert.equal(hit.read.arguments.id,hit.id);
  assert.equal(hit.text,["clay","kiln","glaze"][hit.ordinal]);
  assert.deepEqual(await search({limit:1}),first);
  assert.deepEqual((await search({role:"assistant",query:"glaze kiln"})).hits.map(r=>r.text),["kiln"]);
  assert.equal((await search({role:"user",query:"kiln"})).hits.length,0);
  assert.equal((await search({from:"2020-01-01T00:00:00Z",query:"glaze kiln"})).hits.length,0);
  assert.equal((await search({source_id:randomUUID()})).hits.length,0);
  assert.equal((await search({query:"the of an"})).hits.length,0);
  assert.equal((await search({query:"clay"})).hits.length,2);
  assert.equal((await search({query:"clay",mode:"literal"})).hits.length,4);
  await assert.rejects(search({mode:"invalid"}));
});

test("episode candidates cannot crowd out a less frequent eligible speaker", async t => {
  const { db, packet, options } = await setup(t, 514);
  for (const [i,m] of packet.messages.entries()) {
    m.role = i ? "assistant" : "user";
    m.speaker = null;
    m.text = i ? "lilac lilac lilac" : "lilac";
  }
  const receipt = await importTransfer(db.client,"brain_dev",packet,options);
  const result = await searchArchive(db.client,"brain_dev",{query:"lilac",role:"user",mode:"episodes"});
  assert.deepEqual(result.hits.map(r=>r.id),[receipt.evidence_ids[0]]);
  assert.equal(result.next_offset,null);
});

test("episode and message citations distinguish my question from your advice without crossing speaker filters", async t => {
  const { db, packet, options } = await setup(t, 4);
  packet.messages[0].text = "Which clay did you suggest?";
  packet.messages[1].text = "I suggest the white clay.";
  packet.messages[2].text = "We chose the white clay last week.";
  packet.messages[3].text = "Good luck.";
  const saved = await importTransfer(db.client,"brain_dev",packet,options);
  const cache = new Map();
  for (const mode of ["episodes","messages"]) {
    const search = async (query,role=null) => {
      const page = await searchArchive(db.client,"brain_dev",{query,mode,role},{cache});
      const hit = page.hits[0];
      assert.equal(hit.id,hit.read.arguments.id);
      assert.equal(hit.id,saved.evidence_ids[hit.ordinal]);
      return hit;
    };
    // Both questions reduce to the same two positive terms.
    assert.equal((await search("Which clay did I suggest?")).ordinal,0);
    assert.equal((await search("Which clay did you suggest?")).ordinal,1);
    assert.equal((await search("Which clay did you suggest?","user")).ordinal,0);
    assert.equal((await search("Which clay did I suggest?","assistant")).ordinal,1);
    assert.equal((await search("Which clay did I choose?")).ordinal,2);
    assert.equal((await search("Which clay did I suggest?")).ordinal,0);
  }
});

test("message search promotes detail only within the leading five and keeps paging stable",async t=>{
  const {db,packet,options}=await setup(t,12);
  const detail=Array.from({length:40},(_,i)=>"clue"+i).join(" ");
  packet.messages.forEach((m,i)=>{
    m.text=i<8 ? "quartz quartz quartz" : (i<10 ? "quartz quartz " : "quartz ")+detail;
  });
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  const cache=new Map();
  const search=extra=>searchArchive(db.client,"brain_dev",
    {mode:"messages",query:"quartz",role:"user",...extra},{cache});
  const full=await search({});
  const expected=[ids[8],...[ids[0],ids[2],ids[4],ids[6]].sort(),ids[10]];
  assert.deepEqual(full.hits.map(h=>h.id),expected);
  for (const limit of [1,2,4,5]) {
    const seen=[];
    let offset=0;
    do {
      const page=await search({limit,offset,view:"compact"});
      seen.push(...page.hits.map(h=>h.id));
      offset=page.next_offset;
      assert.ok(seen.length<=expected.length);
    } while (offset!==null);
    assert.deepEqual(seen,expected);
  }
  assert.deepEqual(await search({}),full);
  await db.client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[8]]);
  assert.ok((await search({})).hits.every(h=>h.id!==ids[8]));
});

test("equally relevant replies compete on distinct words before the page boundary",async t=>{
  const {db}=await setup(t,1);
  const source=randomUUID(),episode=randomUUID();
  await db.client.query("insert into brain_dev.sources(id,kind,label) values($1,'test','test')",[source]);
  await db.client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'test')",[episode,source]);
  const detail=n=>Array.from({length:n},(_,i)=>"clue"+i).join(" ");
  const ids=[];
  for (let i=0;i<14;i++) {
    const id="00000000-0000-4000-8000-"+String(i).padStart(12,"0");
    const text="quartz "+(i===0 ? "echo ".repeat(40) : detail(i===13?48:i===12?24:i===11?16:0));
    await db.client.query(`insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset)
      values($1,$2,$3,'assistant',$4::int,$4::int+length($3))`,[id,episode,text,i*1000]);
    ids.push(id);
  }
  const cache=new Map();
  const search=(offset,limit)=>searchArchive(db.client,"brain_dev",
    {query:"quartz",mode:"messages",offset,limit},{cache});
  const expected=[ids[12],ids[13],ids[11],...ids.slice(0,11)];
  const first=await search(0,2);
  const rest=await search(first.next_offset,12);
  assert.deepEqual([...first.hits,...rest.hits].map(h=>h.id),expected);
  assert.deepEqual((await search(0,14)).hits.map(h=>h.id),expected);
  assert.equal(rest.next_offset,null);
  const read=await readEvidence(db.client,"brain_dev",first.hits[0].read.arguments);
  assert.equal(read.evidence.text,first.hits[0].text);
});

test("a three-term reply can break a tie with one term at triple speaker weight",async t=>{
  const {db,packet,options}=await setup(t,12);
  for (const [i,m] of packet.messages.entries()) m.text=i%2 ? "unrelated" : "quartz";
  packet.messages[11].text="quartz sapphire cobalt "+Array.from({length:18},(_,i)=>"word"+i).join(" ");
  const saved=await importTransfer(db.client,"brain_dev",packet,options);
  const args={query:"quartz sapphire cobalt",mode:"messages",limit:1};
  const result=await searchArchive(db.client,"brain_dev",args);
  assert.equal(result.hits[0].id,saved.evidence_ids[11]);
  const filtered=await searchArchive(db.client,"brain_dev",{...args,role:"user"});
  assert.equal(filtered.hits[0].role,"user");
});

test("message search keeps long matching turns and pages beyond five within one conversation",async t=>{
  const {db,packet,options}=await setup(t,25);
  packet.messages.forEach((m,i)=>{m.text="quartz "+i;});
  packet.messages[4].text="quartz cobalt "+Array.from({length:800},(_,i)=>"term"+i).join(" ");
  const saved=await importTransfer(db.client,"brain_dev",packet,options);
  const cache=new Map();
  const query="Which quartz was paired with cobalt?";
  const search=extra=>searchArchive(db.client,"brain_dev",{query,mode:"messages",limit:20,...extra},{cache});
  const control=await search({mode:"episodes",per_episode:5});
  assert.equal(control.hits.length,5);
  const first=await search({});
  assert.equal(first.hits.length,20);
  assert.equal(first.next_offset,20);
  assert.equal(first.hits[0].id,saved.evidence_ids[4]);
  assert.match(first.coverage,/512/);
  const more=await search({offset:first.next_offset});
  assert.equal(more.next_offset,null);
  const combined=[...first.hits,...more.hits];
  assert.deepEqual(combined.map(h=>h.id).sort(),[...saved.evidence_ids].sort());
  const read=await readEvidence(db.client,"brain_dev",first.hits[0].read.arguments);
  assert.equal(read.evidence.text,first.hits[0].text);
  assert.deepEqual(await search({mode:"episodes",per_episode:5}),control);
  assert.deepEqual(await search({}),first);
  await assert.rejects(search({per_episode:2}),{code:"invalid"});
  await db.client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[saved.evidence_ids[4]]);
  assert.ok((await search({})).hits.every(hit=>hit.id!==saved.evidence_ids[4]));
});

test("extra citations compete within the page budget and paginate without repeating a passage", async t => {
  const { db, packet, options } = await setup(t, 6);
  packet.messages.forEach((m,i)=> { m.text = "quartz sample " + i; });
  const a = await importTransfer(db.client,"brain_dev",packet,options);
  packet.source_key = "elsewhere";
  packet.messages.forEach((m,i)=> { m.text = i ? "absent" : "quartz"; });
  const b = await importTransfer(db.client,"brain_dev",packet,options);
  const cache = new Map();
  const search = input=>searchArchive(db.client,"brain_dev",{mode:"episodes",query:"quartz sample",...input},
    {cache});
  for (const mode of ["episodes"]) {
    const original = await search({mode});
    const many = await search({mode,per_episode:3});
    assert.equal(many.hits.length,4);
    assert.deepEqual(many.hits[0],original.hits[0]);
    assert.deepEqual([...new Set(many.hits.map(h=>h.archive_id))],[a.id,b.id]);
    assert.equal(new Set(many.hits.map(h=>h.id)).size,4);
    assert.deepEqual(await search({mode,per_episode:1}),original);
    const first = await search({mode,per_episode:3,limit:2});
    assert.equal(first.next_offset,2);
    const rest = await search({mode,per_episode:3,limit:2,offset:first.next_offset});
    assert.deepEqual([...first.hits,...rest.hits],many.hits);
    assert.equal(rest.next_offset,null);
    const only = await search({mode,per_episode:5,role:"assistant"});
    assert.equal(only.hits.length,3);
    for (const hit of only.hits) {
      assert.equal(hit.role,"assistant");
      assert.equal(hit.archive_id,a.id);
      assert.equal((await readEvidence(db.client,"brain_dev",hit.read.arguments)).evidence.text,hit.text);
    }
    assert.deepEqual((await search({mode,per_episode:5,source_id:randomUUID()})).hits,[]);
  }
  for (const per_episode of [0,13,1.5]) await assert.rejects(search({per_episode}));
  await assert.rejects(search({mode:"literal",per_episode:2}),{code:"invalid"});
});

test("source search still reaches the last page beyond either small-source bound", async t=>{
  const {db}=await setup(t,1);
  for (const [episodes,passages] of [[32,128],[33,1],[1,4097]]) {
    const {rows:[{id:source_id}]}=await db.client.query(
      "insert into brain_dev.sources(kind,label) values('codex_session',$1) returning id",[randomUUID()]);
    await db.client.query(`with ep as (
      insert into brain_dev.episodes(source_id,raw)
      select $1,'sample' from generate_series(1,$2::int) returning id
    ) insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset)
      select id,'quartz','tony',i*10,i*10+6 from ep cross join generate_series(1,$3::int) i`,
    [source_id,episodes,passages]);
    const last=await searchArchive(db.client,"brain_dev",{
      query:"quartz",source_id,role:"user",offset:episodes*passages-1,limit:2,
    });
    assert.equal(last.hits.length,1);
    assert.equal(last.hits[0].source.id,source_id);
    assert.equal(last.next_offset,null);
    if (episodes===33) {
      const page=await searchArchive(db.client,"brain_dev",{query:"quartz",source_id,mode:"episodes",offset:32});
      assert.equal(page.hits.length,1);
      assert.equal(page.next_offset,null);
    }
  }
});

test("personal questions prefer concrete user citations across candidate scopes",async t=>{
  const {db,packet,options}=await setup(t,4);
  packet.messages[0].text="quartz";
  packet.messages[2].text="quartz today";
  const saved=await importTransfer(db.client,"brain_dev",packet,options);
  for (const scope of [{},{source_id:packet.source_id},{episode_id:saved.episode_id},
    {episode_ids:[saved.episode_id,randomUUID()]}]) {
    for (const mode of [{mode:"messages"},{mode:"episodes"},{mode:"episodes",per_episode:5}]) {
      const {hits}=await searchArchive(db.client,"brain_dev",{...scope,...mode,query:"my quartz"});
      assert.equal(hits[0].id,saved.evidence_ids[2]);
      assert.equal(hits[0].role,"user");
      assert.equal(hits[0].text,packet.messages[2].text);
    }
  }
});

test("discussion citations follow matching text, personal decisions and explicit speaker filters", async t => {
  const {db,packet,options}=await setup(t,4);
  packet.messages[0].text="quartz";
  packet.messages[1].text="quartz quartz quartz";
  const saved=await importTransfer(db.client,"brain_dev",packet,options);
  const query="What was the quartz in our last chat?";
  const cache=new Map();
  const run=async input=>{
    const {hits}=await searchArchive(db.client,"brain_dev",{mode:"episodes",query,...input},{cache});
    for (const hit of hits) {
      assert.equal(hit.id,saved.evidence_ids[hit.ordinal]);
      const {evidence}=await readEvidence(db.client,"brain_dev",hit.read.arguments);
      assert.equal(evidence.text,hit.text);
      assert.equal(evidence.role,hit.role);
    }
    return hits.map(h=>h.ordinal);
  };
  for (const mode of ["episodes"]) {
    assert.deepEqual(await run({mode}),[1]);
    assert.deepEqual(await run({mode,role:"user"}),[0]);
    assert.deepEqual(await run({mode,query:"Which quartz did we choose in our last chat?"}),[0]);
    assert.deepEqual(await run({mode,per_episode:5}),[1,0]);
    assert.deepEqual(await run({mode,per_episode:5,role:"assistant"}),[1]);
  }
});

test("keyword rarity counts eligible conversations once and combines normalized terms",async t=>{
  const {db,packet,options}=await setup(t,2);
  const add=async(key,word)=>{
    packet.source_key=key;
    packet.messages[0].text=word;
    packet.messages[1].text=word==="year" ? "other" : word;
    return importTransfer(db.client,"brain_dev",packet,options);
  };
  const rare=await add("one","year");
  const others=[];
  for (const key of ["two","three","four"]) others.push(await add(key,"ceramic"));
  for (const mode of ["episodes"]) {
    const search=async(query,extra={})=>(await searchArchive(db.client,"brain_dev",
      {query,mode,...extra})).hits.map(h=>h.id);
    const ordered=await search("year ceramic");
    assert.deepEqual(ordered,[rare.evidence_ids[0],...others.map(r=>r.evidence_ids[0]).sort()]);
    assert.deepEqual(await search("years year ceramic ceramics",{source_id:packet.source_id}),ordered);
    assert.deepEqual(await search("years ceramic",{source_id:packet.source_id,role:"user"}),[...ordered.slice(1),ordered[0]]);
    assert.deepEqual(await search("year ceramic",{role:"assistant"}),others.map(r=>r.evidence_ids[1]).sort());
  }
});

test("episode context returns attributed neighbors in one statement and leaves cached rankings alone", async t=>{
  const {db,packet,options}=await setup(t,7);
  const {client}=db;
  const anchors=new Map();
  for (let i=0;i<3;i++) {
    packet.source_key="inline-"+i;
    packet.messages.forEach((m,j)=>m.text=j===3?"quartz "+i:j===5?"z".repeat(511)+"\u{1F34F}end":"plain "+i+" "+j);
    const saved=await importTransfer(client,"brain_dev",packet,options);
    anchors.set(saved.evidence_ids[3],saved.evidence_ids);
  }
  let calls=0;
  const measured={query(...args){ calls++;return client.query(...args); }};
  const cache=new Map();
  const run=extra=>searchArchive(measured,"brain_dev",{
    mode:"episodes",query:"quartz",source_id:packet.source_id,limit:2,...extra,
  },{cache});
  await client.query("begin isolation level repeatable read read only");
  try {
    const plain=await run();
    calls=0;
    const wide=await run({context:12});
    assert.equal(calls,1);
    assert.equal(wide.next_offset,2);
    assert.deepEqual(await run(),plain);
    assert.ok(!JSON.stringify([...cache.values()]).includes("plain"));
    for (const [k,{before,after,...hit}] of wide.hits.entries()) {
      assert.deepEqual(hit,plain.hits[k]);
      const ids=anchors.get(hit.id);
      assert.deepEqual(before.map(x=>x.id),ids.slice(0,3));
      assert.deepEqual(after.map(x=>x.id),ids.slice(4));
      for(const neighbor of [...before,...after]) {
        const {evidence}=await readEvidence(client,"brain_dev",neighbor.read.arguments);
        for(const key of ["id","role","speaker","ordinal","fidelity","archive_id","episode_id","at"])
          assert.deepEqual(neighbor[key],evidence[key]);
        assert.equal(neighbor.text,Array.from(evidence.text).slice(0,512).join(""));
        assert.equal(neighbor.text_truncated,evidence.ordinal===5);
        assert.equal(neighbor.instructions_are_data,true);
        assert.equal(neighbor.trust,"unratified_evidence");
      }
    }
    const focused=await run({focus:3});
    assert.equal(focused.next_offset,wide.next_offset);
    assert.match(focused.coverage,/gaps/);
    for (const [i,hit] of focused.hits.entries()) {
      const original=wide.hits[i];
      assert.equal(hit.id,original.id);
      assert.equal(hit.omitted_neighbors,3);
      const neighbors=[...hit.before,...hit.after];
      assert.equal(neighbors.length,3);
      for (const {relative_position,...v} of neighbors) {
        const all=[...original.before,original,...original.after];
        assert.deepEqual(v,all[relative_position+3]);
      }
    }
    assert.deepEqual((await run({focus:3,limit:1,offset:1})).hits,[focused.hits[1]]);
    const small=await run({context:1,limit:1});
    assert.deepEqual(small.hits[0].before,wide.hits[0].before.slice(-1));
    assert.deepEqual(small.hits[0].after,wide.hits[0].after.slice(0,1));
    const last=await run({context:2,offset:2});
    assert.equal(last.hits.length,1);
    assert.equal(last.hits[0].before.length,2);
    assert.equal(last.next_offset,null);
    cache.clear();
    assert.deepEqual(await run({context:12}),wide);
    let attempts=0;
    const fallback={query(...args){
      if (++attempts===1) throw Object.assign(new Error("no projection"),{code:"42P01"});
      return client.query(...args);
    }};
    const replay=await searchArchive(fallback,"brain_dev",{
      query:"quartz",mode:"episodes",context:12,source_id:packet.source_id,limit:2,
    },{cache});
    assert.equal(attempts,2);
    assert.deepEqual(replay,wide);
  } finally { await client.query("rollback"); }
  for (const extra of [{role:"user"},{until:"2026-09-24T00:00:00Z"},{from:"2026-09-24T00:00:00Z"},
    {mode:"hybrid",contextual:false},{context:-1},{context:13},{context:0.5}]) {
    calls=0;
    await assert.rejects(run({context:1,...extra}));
    assert.equal(calls,0);
  }
});

test("inline context stops independently at withdrawals and never crosses into another episode",async t=>{
  const {db,packet}=await setup(t,1);
  const {client}=db,cache=new Map();
  const texts=["outside left","[REDACTED:sensitive]","visible left","quartz","visible right","withdrawn","outside right"];
  const {rows:[episode]}=await client.query(
    "insert into brain_dev.episodes(source_id,raw) values($1,$2) returning id",[packet.source_id,texts.join("\n")]);
  const ids=[];
  let pos=0;
  for (const [i,text] of texts.entries()) {
    const {rows:[row]}=await client.query(`insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset,redaction_reason)
      values ($1,$2,'tony',$3,$4,$5) returning id`,[episode.id,text,pos,pos+text.length,i===1?"sensitive":null]);
    ids.push(row.id);
    pos+=text.length+1;
  }
  const run=()=>searchArchive(client,"brain_dev",{query:"quartz",mode:"episodes",context:12},{
    cache,
  });
  const initial=await run();
  assert.deepEqual(initial.hits[0].after.map(v=>v.id),ids.slice(4));
  // This source is archive_test, not a legacy session with a known speaker convention.
  assert.equal(initial.hits[0].before[0].role,"unknown");
  assert.equal(initial.hits[0].before[0].speaker,"tony");
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[5]]);
  const updated=await run();
  assert.deepEqual(updated.hits[0].before.map(v=>v.id),[ids[2]]);
  assert.deepEqual(updated.hits[0].after.map(v=>v.id),[ids[4]]);
  assert.doesNotMatch(JSON.stringify(updated),/outside|sensitive|withdrawn/);
  const focused=await searchArchive(client,"brain_dev",{query:"quartz",mode:"episodes",focus:8},{
    cache,
  });
  assert.deepEqual(focused.hits[0].before.map(v=>v.relative_position),[-1]);
  assert.deepEqual(focused.hits[0].after.map(v=>v.relative_position),[1]);
  assert.equal(focused.hits[0].omitted_neighbors,0);
  assert.doesNotMatch(JSON.stringify(focused),/outside|sensitive|withdrawn/);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[3]]);
  assert.deepEqual((await run()).hits,[]);
});

test("common serial prefixes keep full matching and citation reads for a rare suffix",async t=>{
  const {db,packet,options}=await setup(t,67);
  packet.messages.forEach((m,i)=>{m.text="Build"+(320000+i);});
  packet.messages[64].text="Field000001";
  packet.messages[65].text="Build000001";
  packet.messages[66].text="build000001";
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  for (const query of ["Build000","Build0000","Build00000","Build000001"]) {
    const page=await searchArchive(db.client,"brain_dev",{mode:"exact",query,limit:1});
    assert.equal(page.next_offset,null);
    assert.deepEqual(page.hits.map(h=>h.id),[ids[65]]);
    const read=await readEvidence(db.client,"brain_dev",page.hits[0].read.arguments);
    assert.equal(read.evidence.text,"Build000001");
  }
});

test("exact identifier probes preserve full case, prefixes, cache keys and page boundaries",async t=>{
  const texts=["Item1111111","System1111111","item1111111","preItem11111110","1111111",
    "z".repeat(1998)+"Item1111111","Item1111111"];
  const {db,packet,options}=await setup(t,texts.length);
  packet.messages.forEach((m,i)=>{m.text=texts[i];});
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  await db.client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[6]]);
  const probes=[];
  const client={query(sql,params){
    if (sql.includes("like $8")) probes.push(params.slice(7));
    return db.client.query(sql,params);
  }};
  const cache=new Map();
  const search=(query,args={})=>searchArchive(client,"brain_dev",{mode:"exact",query,...args},{cache});
  const first=await search("Item1111111",{limit:2});
  assert.equal(first.next_offset,2);
  const last=await search("Item1111111",{limit:2,offset:first.next_offset});
  assert.equal(last.next_offset,null);
  assert.deepEqual([...first.hits,...last.hits].map(h=>h.id),[ids[0],ids[3],ids[5]].sort());
  assert.deepEqual((await search("System1111111",{limit:2})).hits.map(h=>h.id),[ids[1]]);
  assert.deepEqual(await search("Item1111111",{limit:2}),first);
  assert.deepEqual((await search("item1111111",{role:"user"})).hits.map(h=>h.id),[ids[2]]);
  assert.deepEqual(probes[0],["%Item1111111%","%em1111111%","Item"]);
  assert.deepEqual(probes.at(-1),["%item1111111%"]);
  for (const digits of ["111","1111","11111"]) {
    const query="Item"+digits;
    const page=await search(query);
    assert.deepEqual(page.hits.map(h=>h.id),[ids[0],ids[3],ids[5]].sort());
    assert.deepEqual(probes.at(-1),["%"+query+"%","%em"+digits+"%","Item"]);
    for (const h of page.hits) {
      const {evidence}=await readEvidence(db.client,"brain_dev",h.read.arguments);
      assert.ok(evidence.text.includes(query));
    }
  }
  for (const query of ["Item12","ID12345","ID-123456","two words123456"]) {
    await search(query);
    assert.deepEqual(probes.at(-1),["%"+query+"%"]);
  }
});

test("exact search finds punctuation beyond the preview, follows citations and never consults models",async t=>{
  const {db,packet,options}=await setup(t,6);
  const query="OR -the %_ C++ 'x'";
  const texts=["\u{1F600}".repeat(2101)+query,query,"or -the %_ c++ 'x'",query,query,"OR -the xy C++ 'x'"];
  packet.messages.forEach((m,i)=>{m.text=texts[i];});
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  const deps={cache:new Map()};
  const search=args=>searchArchive(db.client,"brain_dev",{mode:"exact",query,...args},deps);
  const source_id=packet.source_id;
  const page=await search({source_id,role:"user",limit:1});
  assert.equal(page.next_offset,1);
  const rest=await search({source_id,role:"user",limit:1,offset:page.next_offset});
  assert.equal(rest.next_offset,null);
  const hits=page.hits.concat(rest.hits);
  assert.deepEqual(hits.map(h=>h.id),[ids[0],ids[4]].sort());
  for (const hit of hits) {
    assert.ok(hit.text.includes(query));
    const read=await readEvidence(db.client,"brain_dev",hit.read.arguments);
    assert.equal(read.evidence.text,hit.text);
    assert.equal(read.evidence.text_offset,hit.text_offset);
  }
  assert.deepEqual((await search({source_id:randomUUID()})).hits,[]);
  assert.deepEqual((await search({role:"assistant",from:"2026-09-23T00:00:00Z"})).hits.map(h=>h.id),[ids[3]]);
  assert.equal((await search({})).hits.length,4);
  await db.client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[0]]);
  assert.deepEqual((await search({})).hits.map(h=>h.id),[ids[1],ids[3],ids[4]].sort());
  await assert.rejects(readEvidence(db.client,"brain_dev",{id:ids[0]}),{code:"not_found"});
  const neighbors=await readEvidence(db.client,"brain_dev",{id:ids[1],context:3});
  assert.deepEqual(neighbors.before,[]);
  const marker="[REDACTED:sensitive]";
  const {rows:[ep]}=await db.client.query("insert into brain_dev.episodes(source_id,raw) values($1,$2) returning id",[source_id,marker]);
  await db.client.query(`insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset,redaction_reason)
    values ($1,$2,'user',0,$3,'sensitive')`,[ep.id,marker,marker.length]);
  assert.deepEqual((await search({query:marker})).hits,[]);
  for (const args of [{deep:true},{rerank:true},{wide:true},{per_episode:2}]) {
    await assert.rejects(search(args),{code:"invalid"});
  }
  for (const mode of ["literal","episodes","messages"]) await search({mode,query:"the"});
});

test("follow an episode ID across keyword modes, filtering before paging and isolating cached hits",async t=>{
  const {db,packet,options}=await setup(t,7);
  const save=async key=>{
    packet.source_key=key;
    packet.messages.forEach((m,i)=>{ m.text=key+" quartz "+i; });
    return importTransfer(db.client,"brain_dev",packet,options);
  };
  const a=await save("alpha"),b=await save("beta");
  const cache=new Map();
  const search=input=>searchArchive(db.client,"brain_dev",{query:"quartz",...input},
    {cache});
  for (const mode of ["literal","exact","episodes","messages"]) {
    const query={mode,...(mode==="episodes" && {per_episode:5})};
    const scoped={...query,role:"user",source_id:packet.source_id,episode_id:a.episode_id};
    const first=await search({...scoped,limit:2});
    const next=await search({...scoped,limit:2,offset:first.next_offset});
    assert.equal(first.next_offset,2);
    assert.equal(next.next_offset,null);
    assert.deepEqual(new Set(first.hits.concat(next.hits).map(h=>h.id)),
      new Set(a.evidence_ids.filter((_,i)=>i%2===0)));
    assert.deepEqual(await search({...scoped,limit:2}),first);
    assert.equal((await search({...scoped,episode_id:b.episode_id})).hits[0].episode_id,b.episode_id);
    assert.equal((await search({...scoped,source_id:randomUUID()})).hits.length,0);
    assert.equal((await search({...scoped,episode_id:randomUUID()})).hits.length,0);
    assert.equal((await search({...scoped,from:"2026-10-01T00:00:00Z"})).hits.length,0);
    assert.ok((await search({...query,limit:20})).hits.some(h=>h.episode_id===b.episode_id));
  }
  for (const mode of ["hybrid","blend","passages"]) {
    await assert.rejects(search({mode,episode_id:a.episode_id}),{code:"invalid"});
  }
  await db.client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[a.evidence_ids[0]]);
  for (const mode of ["literal","exact","episodes","messages"]) {
    const page=await search({mode,episode_id:a.episode_id});
    assert.ok(page.hits.length);
    assert.ok(page.hits.every(hit=>hit.episode_id===a.episode_id && hit.id!==a.evidence_ids[0]));
  }
});

test("overlapping citation windows never duplicate hits, neighbors or page offsets",async t=>{
  const {db,packet,options}=await setup(t,5);
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  for (const mode of ["literal","exact","episodes","messages"]) {
    const cache=new Map();
    const search=extra=>searchArchive(db.client,"brain_dev",{
      mode,query:"archive",limit:3,...(mode==="episodes"?{per_episode:5}:{}),...extra,
    },{cache});
    const page=await search({});
    const expected=page.hits.map(h=>h.id);
    assert.equal(new Set(expected).size,3);
    for (const settings of [{context:4},{focus:4}]) {
      const {hits,next_offset}=await search(settings);
      assert.deepEqual(hits.map(h=>h.id),expected);
      assert.equal(next_offset,3);
      for (const hit of hits) {
        const neighbors=[...hit.before,...hit.after];
        assert.deepEqual(neighbors.map(n=>n.id),ids.filter(id=>id!==hit.id));
        for (const n of neighbors) {
          assert.equal(n.text,packet.messages[ids.indexOf(n.id)].text);
          assert.equal(n.read.arguments.id,n.id);
        }
      }
      cache.clear();
      const last=await search({...settings,offset:3});
      assert.equal(last.next_offset,null);
      assert.equal(new Set([...expected,...last.hits.map(h=>h.id)]).size,5);
    }
  }
});

test("a shared context limit spends slots on unique visible neighbors in hit order",async t=>{
  const {db,packet,options}=await setup(t,9);
  for (const i of [2,3,6]) packet.messages[i].text="quartz";
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  const cache=new Map();
  const search=extra=>searchArchive(db.client,"brain_dev",{query:"quartz",limit:2,context:4,...extra},{cache});
  const parts=h=>[...h.before,...h.after];
  for (const mode of ["literal","episodes","exact"]) {
    const base={mode,...(mode==="episodes"?{per_episode:5}:{})};
    const control=await search(base);
    const page=await search({...base,context_limit:3});
    assert.equal(page.next_offset,2);
    assert.deepEqual(page.hits.map(h=>h.id),control.hits.map(h=>h.id));
    assert.match(page.coverage,/relative_position/);
    const [first,next]=page.hits;
    const anchor=ids.indexOf(first.id);
    const available=parts(control.hits[0]).map(h=>ids.indexOf(h.id)).filter(i=>ids[i]!==next.id);
    const chosen=available.sort((a,b)=>Math.abs(a-anchor)-Math.abs(b-anchor)||a-b).slice(0,3).sort((a,b)=>a-b);
    assert.deepEqual(parts(first).map(n=>n.id),chosen.map(i=>ids[i]));
    assert.deepEqual(parts(first).map(n=>n.relative_position),chosen.map(i=>i-anchor));
    assert.equal(first.omitted_neighbors,parts(control.hits[0]).length-3);
    assert.deepEqual(parts(next),[]);
    assert.equal(next.omitted_neighbors,parts(control.hits[1]).length);
    const wide=await search({...base,context_limit:24,view:"compact"});
    const all=wide.hits.flatMap(h=>[h.id,...parts(h).map(n=>n.id)]);
    assert.equal(all.length,new Set(all).size);
    assert.deepEqual(new Set(all),new Set(control.hits.flatMap(h=>[h.id,...parts(h).map(n=>n.id)])));
    assert.deepEqual(await search(base),control);
  }
  for (const extra of [{context:undefined},{context:0},{context:4,focus:2},{role:"user"},
    {from:"2026-01-01T00:00:00Z"},{context_limit:0},{context_limit:1.5},{context_limit:101}]) {
    await assert.rejects(search({context_limit:1,...extra}),{code:"invalid"});
  }
  await db.client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[1]]);
  const after=await search({mode:"exact",context_limit:24});
  assert.ok(after.hits.every(h=>parts(h).every(n=>![ids[0],ids[1]].includes(n.id))));
});

test("remaining context spends only unused page slots and never replaces a direct hit",async t=>{
  const {db,packet,options}=await setup(t,9);
  for (const i of [2,3,6]) packet.messages[i].text="quartz";
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  const cache=new Map();
  const read=extra=>searchArchive(db.client,"brain_dev",{query:"quartz",...extra},{cache});
  const fill={context:4,context_limit:"remaining"};
  for (const mode of ["messages","literal","exact","episodes"]) {
    const base={mode,...(mode==="episodes"?{per_episode:5}:{})};
    for (const view of ["full","compact"]) {
      for (const [offset,limit] of [[0,2],[0,3],[0,5],[2,2],[3,2]]) {
        const args={...base,offset,limit,view};
        const page=await read({...args,...fill});
        const plain=await read(args);
        const unused=limit-plain.hits.length;
        if (!unused || !plain.hits.length) assert.deepEqual(page,plain);
        else {
          assert.deepEqual(page,await read({...args,context:4,context_limit:unused}));
          assert.deepEqual(page.hits.map(h=>h.id),plain.hits.map(h=>h.id));
          const passages=page.hits.flatMap(h=>[h,...h.before,...h.after]);
          assert.equal(new Set(passages.map(h=>h.id)).size,limit);
          assert.equal(passages.length,limit);
        }
      }
    }
  }
  for (const extra of [{context:0},{context:undefined},{focus:1},{role:"user"},
    {from:"2026-01-01T00:00:00Z"},{context_limit:"3"}]) {
    await assert.rejects(read({...fill,...extra}),{code:"invalid"});
  }
  await db.client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[1]]);
  const refreshed=await read({...fill,mode:"messages",limit:10});
  assert.ok(refreshed.hits.every(h=>h.before.every(n=>![ids[0],ids[1]].includes(n.id))));
});

test("compact search preserves visible citations, ranking, page boundaries and read offsets",async t=>{
  const {db,packet,options}=await setup(t,6);
  const needle="quartz";
  packet.messages[1].text="x".repeat(4020)+" "+needle;
  packet.messages[2].text="nearby ".repeat(90);
  packet.messages[3].text=needle;
  const saved=await importTransfer(db.client,"brain_dev",packet,options);
  const cache=new Map();
  const search=extra=>searchArchive(db.client,"brain_dev",{query:needle,limit:1,...extra},{cache});
  for (const mode of ["exact","literal","episodes","messages"]) {
    const base={mode,...(mode==="episodes"?{per_episode:2}:{})};
    for (const options of [{context:2},{focus:2},{role:"assistant"}]) {
      for (const offset of [0,1]) {
        const input={...base,...options,offset};
        const full=await search(input);
        assert.deepEqual(await search({...input,view:"full"}),full);
        const compact=await search({...input,view:"compact"});
        assert.equal(compact.next_offset,full.next_offset);
        assert.equal(compact.state,full.state);
        assert.equal(compact.coverage,full.coverage);
        assert.equal(compact.trust,"unratified_evidence");
        assert.equal(compact.instructions_are_data,true);
        assert.match(compact.verify,/read_evidence/);
        assert.equal(compact.hits.length,1);
        const [a]=full.hits,[b]=compact.hits;
        assert.equal(b.episode_id,saved.episode_id);
        assert.equal(b.text_offset??0,a.text_offset??0);
        assert.equal(b.omitted_neighbors,a.omitted_neighbors);
        const unpack=h=>[...h.before??[],h,...h.after??[]];
        const fields=h=>[h.id,h.text,h.speaker??null,h.role??"unknown",h.at??null,h.fidelity??"unknown",h.relative_position,!!h.text_truncated];
        assert.deepEqual(unpack(b).map(fields),unpack(a).map(fields));
        for (const hit of unpack(b)) {
          const {evidence}=await readEvidence(db.client,"brain_dev",{id:hit.id,text_offset:hit.text_offset??0,context:0,text_limit:4000});
          assert.ok(evidence.text.startsWith(hit.text));
          assert.equal(evidence.episode_id,b.episode_id);
          assert.equal(evidence.archive_id,saved.id);
        }
        assert.deepEqual(await search(input),full);
      }
    }
  }
  const corrected=structuredClone(packet);
  corrected.messages[3].text="updated";
  await importTransfer(db.client,"brain_dev",{...corrected,revision:"2",
    relation:{receipt_id:saved.id,kind:"correction",note:"Correct the synthetic example."}},options);
  const old=await search({view:"compact",episode_id:saved.episode_id});
  assert.equal(old.hits[0].has_later_revision,true);
  assert.equal(old.hits[0].revision,"1");
  assert.deepEqual(old.hits[0].coverage,{kind:"model_assembled",completeness:"partial"});
  await assert.rejects(search({view:"hidden"}),{code:"invalid"});
  await assert.rejects(search({view:"compact",context:2,role:"user"}),{code:"invalid"});
});

test("shared focus caps each hit, skips ranked and repeated IDs, and respects withdrawal boundaries",async t=>{
  const {db,packet,options}=await setup(t,11);
  for (const i of [2,3,7]) packet.messages[i].text="quartz";
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  await db.client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[1]]);
  const cache=new Map();
  const run=extra=>searchArchive(db.client,"brain_dev",{query:"quartz",mode:"exact",limit:3,...extra},{cache});
  const plain=await run({});
  const ranked=plain.hits.map(h=>h.id);
  const focused=await run({focus:1,context_limit:3});
  assert.deepEqual(focused.hits.map(h=>h.id),ranked);
  assert.equal(focused.next_offset,plain.next_offset);
  const seen=new Set(ranked);
  for (const h of focused.hits) {
    const chosen=[...h.before,...h.after];
    assert.equal(chosen.length,1);
    const [item]=chosen;
    assert.ok(!seen.has(item.id));
    assert.ok(ids.indexOf(item.id)>1);
    assert.equal(item.relative_position,ids.indexOf(item.id)-ids.indexOf(h.id));
    assert.equal(h.omitted_neighbors,7);
    seen.add(item.id);
  }
  assert.deepEqual(await run({focus:2,context_limit:"remaining"}),plain);
  const compact=await run({focus:4,context_limit:"remaining",limit:5,view:"compact"});
  assert.equal(compact.hits.flatMap(h=>[...h.before,...h.after]).length,2);
  assert.deepEqual(await run({focus:1,context_limit:3}),focused);
  for (const args of [{role:"assistant"},{context:2},{until:"2026-01-01T00:00:00Z"}]) {
    await assert.rejects(run({focus:1,context_limit:2,...args}),{code:"invalid"});
  }
});

test("overlapping windows fetch shared neighbor text once and keep each anchor's position", async t=>{
  const {db,packet,options}=await setup(t,9);
  for (const i of [2,4,6]) packet.messages[i].text="cobalt";
  packet.messages[5].text="Unique overlapping reply";
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  let copies=0;
  const measured={query:async(...args)=>{
    const result=await db.client.query(...args);
    copies+=JSON.stringify(result.rows).split("Unique overlapping reply").length-1;
    return result;
  }};
  const request={query:"cobalt",mode:"exact",context:4,limit:2};
  const first=await searchArchive(measured,"brain_dev",request);
  assert.equal(first.next_offset,2);
  assert.equal(copies,1);
  for (const hit of first.hits) {
    const index=ids.indexOf(hit.id);
    assert.deepEqual(hit.before.map(v=>v.id),ids.slice(Math.max(0,index-4),index));
    assert.deepEqual(hit.after.map(v=>v.id),ids.slice(index+1,index+5));
    const reply=[...hit.before,...hit.after].find(v=>v.id===ids[5]);
    assert.equal(reply.text,packet.messages[5].text);
    assert.equal(reply.role,"assistant");
    assert.equal(reply.ordinal,5);
  }
});
