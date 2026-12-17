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

test("hybrid search cites semantic matches, deduplicates episodes and filters both inputs", async t => {
  const { db, packet, options } = await setup(t, 2);
  const vector = (x,y) => [x,y,...Array(766).fill(0)];
  const add = async (key,user,assistant,values) => {
    packet.source_key = key;
    packet.messages[0].text = user;
    packet.messages[1].text = assistant;
    const saved = await importTransfer(db.client,"brain_dev",packet,options);
    for (const [i,v] of values.entries()) {
      await db.client.query("update brain_dev.evidence set embedding=$2::vector where id=$1",
        [saved.evidence_ids[i],JSON.stringify(v)]);
    }
    return saved;
  };
  const a = await add("bike","bicycle","pedals",[vector(1,0),vector(0.9,0.1)]);
  const b = await add("road","cycling","saddle",[vector(0.7,0.3),vector(0,1)]);
  await add("weak","planet","star",[vector(0.1,0.9)]);
  const c = await add("unindexed","cycling","tour",[]);
  const cache = new Map();
  const ask = (args={},v=vector(1,0)) => searchArchive(db.client,"brain_dev",
    {query:"cycling",mode:"hybrid",...args},{embedQuery:async()=>v,cache});
  const full = await ask();
  assert.equal(full.hits.length,3);
  assert.deepEqual(new Set(full.hits.map(h=>h.archive_id)),new Set([a.id,b.id,c.id]));
  assert.deepEqual(await ask(),full);
  const expanded = (await ask({per_episode:3})).hits;
  assert.deepEqual(expanded.slice(0,3),full.hits);
  assert.equal(expanded.length,4);
  assert.equal(expanded[3].id,a.evidence_ids[1]);
  assert.deepEqual((await ask({per_episode:3,role:"user"})).hits,full.hits);
  assert.deepEqual((await ask({per_episode:3,until:"2020-01-01T00:00:00Z"})).hits,[]);
  const hit = full.hits.find(h=>h.archive_id===a.id);
  assert.equal(hit.id,a.evidence_ids[0]);
  assert.equal((await readEvidence(db.client,"brain_dev",hit.read.arguments)).evidence.text,"bicycle");
  assert.deepEqual((await ask({role:"assistant"})).hits.map(h=>h.text),["pedals"]);
  assert.deepEqual((await ask({source_id:randomUUID()})).hits,[]);
  assert.deepEqual((await ask({until:"2020-01-01T00:00:00Z"})).hits,[]);
  assert.equal((await ask({limit:1})).next_offset,1);
  assert.deepEqual((await ask({offset:1})).hits,full.hits.slice(1));
  assert.deepEqual((await ask({query:"space"},vector(0,1))).hits.map(h=>h.text),["saddle","planet"]);
  assert.equal((await ask({},vector(0,1))).hits.some(h=>h.archive_id===a.id),false);
  await assert.rejects(ask({},[1]),{code:"unavailable"});
  await assert.rejects(ask({},vector(0,0)),{code:"unavailable"});
  await db.client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[a.evidence_ids[0]]);
  assert.deepEqual((await ask({query:"bicycle",role:"user"})).hits.map(h=>h.archive_id),[b.id]);
});

test("hybrid lookup widens only the current autocommit statement", async t => {
  const { db, packet, options } = await setup(t, 1);
  const saved = await importTransfer(db.client,"brain_dev",packet,options);
  const v = [1,...Array(767).fill(0)];
  await db.client.query("update brain_dev.evidence set embedding=$1::vector where id=$2",[JSON.stringify(v),saved.evidence_ids[0]]);
  const setting = async () => (await db.client.query("show hnsw.ef_search")).rows[0]["hnsw.ef_search"];
  const before = await setting();
  let during;
  const observed = {
    getTransactionStatus: () => db.client.getTransactionStatus(),
    async query(sql,params) {
      const result = await db.client.query(sql.replace("e.id, e.episode_id, e.quote,",
        "current_setting('hnsw.ef_search') as breadth,e.id, e.episode_id, e.quote,"),params);
      during = result.rows[0].breadth;
      return result;
    },
  };
  const run = () => searchArchive(observed,"brain_dev",{mode:"hybrid",query:"other"},{embedQuery:async()=>v});
  await run();
  assert.equal(Number(during),Math.max(200,Number(before)));
  assert.equal(await setting(),before);
  await db.client.query("begin");
  try {
    await db.client.query("set local hnsw.ef_search=64");
    await run();
    assert.equal(during,"64");
    assert.equal(await setting(),"64");
  } finally { await db.client.query("rollback"); }
});

test("episode citations distinguish my question from your advice without crossing speaker filters", async t => {
  const { db, packet, options } = await setup(t, 4);
  packet.messages[0].text = "Which clay did you suggest?";
  packet.messages[1].text = "I suggest the white clay.";
  packet.messages[2].text = "We chose the white clay last week.";
  packet.messages[3].text = "Good luck.";
  const saved = await importTransfer(db.client,"brain_dev",packet,options);
  const cache = new Map();
  const search = async (query,role=null) => {
    const page = await searchArchive(db.client,"brain_dev",{query,mode:"episodes",role},{cache});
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
    {cache,embedQuery:async()=>[1,...Array(767).fill(0)]});
  for (const mode of ["episodes","hybrid"]) {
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

test("hybrid pages retain a paraphrase alongside an eligible keyword match from the same episode", async t => {
  const { db, packet, options } = await setup(t,6);
  const { client } = db;
  const texts = ["cycling in Rome","bicycle ride","cycling","train trip","missing","airplane"];
  packet.messages.forEach((message,i)=> { message.text=texts[i]; });
  const { evidence_ids:ids } = await importTransfer(client,"brain_dev",packet,options);
  const v = y=>[1,y,...Array(766).fill(0)];
  for (const [i,y] of [0.1,0,0.2,4,0.3].entries()) {
    await client.query("update brain_dev.evidence set embedding=$2::vector where id=$1",[ids[i],JSON.stringify(v(y))]);
  }
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[4]]);
  const cache = new Map();
  const run = options=>searchArchive(client,"brain_dev",{mode:"hybrid",query:"cycling",...options},
    {cache,embedQuery:async()=>v(0)});
  const base = await run({});
  const multi = await run({per_episode:5});
  assert.equal(base.hits.length,1);
  assert.deepEqual(multi.hits[0],base.hits[0]);
  assert.equal(multi.hits.length,3);
  assert.deepEqual(new Set(multi.hits.map(h=>h.id)),new Set(ids.slice(0,3)));
  assert.equal(multi.next_offset,null);
  assert.deepEqual((await run({per_episode:2})).hits,multi.hits.slice(0,2));
  const first = await run({per_episode:5,limit:2});
  const last = await run({per_episode:5,limit:2,offset:first.next_offset});
  assert.deepEqual([...first.hits,...last.hits],multi.hits);
  assert.deepEqual((await run({per_episode:5,role:"user"})).hits.map(h=>h.id).sort(),[ids[0],ids[2]].sort());
  assert.deepEqual((await run({per_episode:5,from:"2026-09-23T00:00:00Z"})).hits.map(h=>h.id),[ids[0]]);
  const paraphrase = multi.hits.find(h=>h.id===ids[1]);
  assert.equal((await readEvidence(client,"brain_dev",paraphrase.read.arguments)).evidence.text,texts[1]);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[1]]);
  assert.equal((await run({per_episode:5})).hits.length,2);
});

test("local reranking scores a fixed eligible prefix before pagination and fails closed", async t => {
  const { db, packet, options } = await setup(t, 6);
  for (let i=0;i<6;i++) {
    packet.source_key = "topic-"+i;
    packet.messages.forEach((m,j)=> { m.text = "quartz "+i+" example "+j; });
    await importTransfer(db.client,"brain_dev",packet,options);
  }
  const cache = new Map();
  const embedQuery = async()=>[1,...Array(767).fill(0)];
  const run = (input,scorePassages)=>searchArchive(db.client,"brain_dev",
    {mode:"hybrid",query:"quartz",per_episode:5,rerank:true,...input},{cache,embedQuery,scorePassages});
  const before = await run({limit:20,rerank:false});
  const tail = await run({limit:20,offset:20,rerank:false});
  const scores = async (query,texts)=>{
    assert.equal(query,"quartz");
    assert.deepEqual(texts,before.hits.map(h=>h.text));
    return texts.map((_,i)=>i*10);
  };
  const first = await run({limit:5},scores);
  assert.equal(first.next_offset,5);
  assert.deepEqual(first.hits[0],before.hits[0]);
  assert.deepEqual(first.hits[1],before.hits.at(-1));
  const second = await run({offset:5,limit:18},scores);
  const third = await run({offset:second.next_offset,limit:18},()=>assert.fail("past reranked prefix"));
  const expected=[before.hits[0],...before.hits.slice(1).reverse(),...tail.hits];
  assert.deepEqual([...first.hits,...second.hits,...third.hits],expected);
  assert.equal(third.next_offset,null);
  assert.deepEqual(await run({limit:20,rerank:false}),before);
  const filtered = await run({role:"assistant"},async (_,texts)=>{
    assert.equal(texts.length,18);
    assert.ok(texts.every(s=>/[135]$/.test(s)));
    return texts.map(()=>0);
  });
  assert.ok(filtered.hits.every(h=>h.role==="assistant"));
  for (const mode of ["literal","episodes"]) {
    await assert.rejects(run({mode,per_episode:undefined},scores),{code:"invalid"});
  }
  for (const fail of [()=>[],(_,texts)=>texts.map(()=>NaN),()=>{ throw new Error("private"); }]) {
    cache.clear(); // A new scorer must run on a cold page.
    await assert.rejects(run({},fail),{code:"unavailable",message:"Tbrain unavailable"});
  }
});

test("personal search pages across the model and candidate cutoffs never omit or replay eligible hits", async t => {
  const { db, packet, options } = await setup(t, 8);
  for (let i=0;i<11;i++) {
    packet.source_key="timeline-"+i;
    packet.messages.forEach((m,j)=>{
      m.text=(j===6 ? "I bought quartz yesterday " : "quartz samples ")+i+" "+j;
    });
    await importTransfer(db.client,"brain_dev",packet,options);
  }
  const cache = new Map();
  const scorePassages = async (_,texts)=>{
    assert.equal(texts.length,20);
    return texts.map(s=>s.includes("yesterday") ? 12 : 0);
  };
  const run=(input,score=scorePassages)=>searchArchive(db.client,"brain_dev",
    {query:"How many quartz samples did I buy?",mode:"hybrid",per_episode:5,rerank:true,...input},
    {cache,embedQuery:async()=>[1,...Array(767).fill(0)],scorePassages:score});
  const pages=async (limit,rerank)=>{
    const hits=[];
    let offset=0;
    do {
      const page=await run({limit,offset,rerank},offset>=40 ? ()=>assert.fail("late model call") : scorePassages);
      assert.ok(page.hits.length<=limit);
      hits.push(...page.hits);
      offset=page.next_offset;
      if (offset!==null) assert.equal(offset,hits.length);
    } while (offset!==null);
    return hits;
  };
  const raw=await pages(20,false);
  const ranked=await pages(20,true);
  assert.equal(raw.length,55);
  assert.deepEqual(ranked,await pages(13,true));
  assert.deepEqual(ranked,await pages(10,true));
  assert.deepEqual((await run({limit:5})).hits,ranked.slice(0,5));
  assert.deepEqual(ranked.slice(40),raw.slice(40));
  assert.deepEqual(ranked[0],raw[0]);
  assert.deepEqual(ranked.map(h=>h.id).sort(),raw.map(h=>h.id).sort());
  for (const offset of [19,20,39,40]) {
    const page=await run({limit:3,offset});
    assert.deepEqual(page.hits,ranked.slice(offset,offset+3));
  }
});

test("a narrow source keeps its paraphrase when other sources own all closest neighbors", async t=>{
  const {db,packet,options}=await setup(t,2);
  packet.messages[0].text="A blue bicycle needs a patch";
  packet.messages[1].text="A spare tube";
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  const vector=y=>JSON.stringify([1,y,...Array(766).fill(0)]);
  await db.client.query("update brain_dev.evidence set embedding=$1::vector where id=any($2::uuid[])",[vector(0.8),ids]);
  await db.client.query(`with s as (
    insert into brain_dev.sources(kind,label) values('codex_session','other') returning id
  ), ep as (
    insert into brain_dev.episodes(source_id,raw) select id,'other' from s returning id
  ) insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset,embedding)
    select id,'other','tony',i*10,i*10+5,$1::vector from ep cross join generate_series(1,300) i`,[vector(0)]);
  // Exercise the approximate index even on this small fixture.
  const search=extra=>searchArchive(db.client,"brain_dev",{
    query:"repair puncture",mode:"hybrid",source_id:packet.source_id,role:"user",...extra,
  },{embedQuery:async()=>JSON.parse(vector(0))});
  await db.client.query("begin");
  try {
    await db.client.query("set local enable_seqscan=off");
    await db.client.query("set local hnsw.ef_search=10");
    const direct=await search({});
    assert.deepEqual(direct.hits.map(h=>h.id),[ids[0]]);
    assert.equal((await readEvidence(db.client,"brain_dev",direct.hits[0].read.arguments)).evidence.text,packet.messages[0].text);
    assert.deepEqual((await search({role:"assistant"})).hits.map(h=>h.id),[ids[1]]);
    assert.deepEqual((await search({until:"2020-01-01T00:00:00Z"})).hits,[]);
    await db.client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[0]]);
    assert.deepEqual((await search({})).hits,[]);
  } finally { await db.client.query("rollback"); }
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

test("repeated semantic matches from one conversation leave room for other episodes", async t=>{
  const {db,packet,options}=await setup(t,1);
  const {client}=db;
  const vector=y=>JSON.stringify([1,y,...Array(766).fill(0)]);
  packet.messages[0].text="The spare tube is in the garage";
  const {evidence_ids:[id]}=await importTransfer(client,"brain_dev",packet,options);
  await client.query("update brain_dev.evidence set embedding=$1::vector where id=$2",[vector(0.8),id]);
  const {rows:[ep]}=await client.query(
    "insert into brain_dev.episodes(source_id,raw) values($1,'sample') returning id",[packet.source_id]);
  const add=async (start,end)=>client.query(`insert into brain_dev.evidence
    (episode_id,quote,speaker,start_offset,end_offset,embedding)
    select $1,'other','tony',i*10,i*10+5,$2::vector from generate_series($3::int,$4::int) i`,
  [ep.id,vector(0),start,end]);
  const search=extra=>searchArchive(client,"brain_dev",{query:"puncture",mode:"hybrid",...extra},
    {embedQuery:async()=>JSON.parse(vector(0))});
  // Test the SQL candidate limit independently of approximate graph traversal.
  await client.query("begin");
  try {
    await client.query("set local enable_indexscan=off");
    await add(1,96);
    const global=await search({});
    assert.equal(global.hits.length,2);
    assert.equal(global.hits[1].id,id);
    await add(97,300);
    const scoped={source_id:packet.source_id};
    const page=await search({...scoped,per_episode:3});
    assert.equal(page.hits.length,4);
    assert.equal(page.hits[1].id,id);
    assert.equal(new Set(page.hits.map(h=>h.id)).size,4);
    const first=await search({...scoped,per_episode:3,limit:1});
    const rest=await search({...scoped,per_episode:3,offset:first.next_offset});
    assert.deepEqual([...first.hits,...rest.hits],page.hits);
    assert.equal((await readEvidence(client,"brain_dev",page.hits[1].read.arguments)).evidence.text,packet.messages[0].text);
    await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[id]);
    assert.deepEqual((await search(scoped)).hits.map(h=>h.episode_id),[ep.id]);
  } finally { await client.query("rollback"); }
});

test("event reranking compares eligible vectors without exposing scores or replaying a stale page", async t=>{
  const {db,packet,options}=await setup(t,5);
  for (const [i,n] of [[0,3],[2,2],[4,1]]) packet.messages[i].text="quartz ".repeat(n).trim();
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  const query=[1,...Array(767).fill(0)];
  await db.client.query("update brain_dev.evidence set embedding=$1::vector where id=$2",[JSON.stringify(query),ids[4]]);
  const cache=new Map();
  const run=extra=>searchArchive(db.client,"brain_dev",{
    query:"How many quartz samples?",mode:"hybrid",per_episode:5,role:"user",rerank:true,...extra,
  },{cache,embedQuery:async()=>query,scorePassages:async (_,texts)=>texts.map(()=>0)});
  const raw=await run({rerank:false});
  assert.deepEqual(raw.hits.map(h=>h.id),[ids[0],ids[2],ids[4]]);
  const ranked=await run({});
  assert.deepEqual(ranked.hits,[raw.hits[0],raw.hits[2],raw.hits[1]]);
  assert.ok(ranked.hits.every(hit=>!("distance" in hit)));
  assert.deepEqual(await run({}),ranked);
  await db.client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[4]]);
  assert.deepEqual((await run({})).hits,raw.hits.slice(0,2));
});

test("discussion citations follow matching text, personal decisions and explicit speaker filters", async t => {
  const {db,packet,options}=await setup(t,4);
  packet.messages[0].text="quartz";
  packet.messages[1].text="quartz quartz quartz";
  const saved=await importTransfer(db.client,"brain_dev",packet,options);
  const query="What was the quartz in our last chat?";
  const cache=new Map();
  const embedQuery=async()=>[1,...Array(767).fill(0)];
  const run=async input=>{
    const {hits}=await searchArchive(db.client,"brain_dev",{mode:"episodes",query,...input},{cache,embedQuery});
    for (const hit of hits) {
      assert.equal(hit.id,saved.evidence_ids[hit.ordinal]);
      const {evidence}=await readEvidence(db.client,"brain_dev",hit.read.arguments);
      assert.equal(evidence.text,hit.text);
      assert.equal(evidence.role,hit.role);
    }
    return hits.map(h=>h.ordinal);
  };
  for (const mode of ["episodes","hybrid"]) {
    assert.deepEqual(await run({mode}),[1]);
    assert.deepEqual(await run({mode,role:"user"}),[0]);
    assert.deepEqual(await run({mode,query:"Which quartz did we choose in our last chat?"}),[0]);
    assert.deepEqual(await run({mode,per_episode:5}),[1,0]);
    assert.deepEqual(await run({mode,per_episode:5,role:"assistant"}),[1]);
  }
});

test("hybrid reranking uses the conversation weights only for a single citation cap", async t=>{
  const {db,packet,options}=await setup(t,2);
  for (let i=0;i<3;i++) {
    packet.source_key="sample-"+i;
    packet.messages[0].text=i===2 ? "No reply" : "quartz";
    packet.messages[1].text=i===2 ? "quartz" : "No reply";
    await importTransfer(db.client,"brain_dev",packet,options);
  }
  const cache=new Map();
  const run=async input=>{
    const page=await searchArchive(db.client,"brain_dev",{
      mode:"hybrid",query:"Where did I buy my quartz?",rerank:true,...input,
    },{cache,embedQuery:async()=>[1,...Array(767).fill(0)],scorePassages:async()=>[0,0,5]});
    return page.hits.map(hit=>hit.role);
  };
  assert.deepEqual(await run({rerank:false}),["user","user","assistant"]);
  assert.deepEqual(await run({}),["user","assistant","user"]);
  assert.deepEqual(await run({per_episode:2}),["user","user","assistant"]);
  assert.deepEqual(await run({per_episode:1}),["user","assistant","user"]);
});

test("wide hybrid search preserves ten, finds weaker paraphrases and isolates both caches",async t=>{
  const {db,packet,options}=await setup(t,1);
  const client=db.client;
  const vector=y=>[1,y,...Array(766).fill(0)];
  const add=async (key,text,y)=>{
    packet.source_key=key;
    packet.messages[0].text=text;
    const {evidence_ids:[id]}=await importTransfer(client,"brain_dev",packet,options);
    if (y!==null) await client.query("update brain_dev.evidence set embedding=$1 where id=$2",[JSON.stringify(vector(y)),id]);
    return id;
  };
  const words=[];
  for (let i=0;i<26;i++) words.push(await add("word-"+i,"quartz",null));
  const weak=await add("weak","silica",2.1); // cosine 0.43
  await add("below","feldspar",2.5);
  const hidden=await add("hidden","mineral",0);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[hidden]);
  const cache=new Map();
  const run=extra=>searchArchive(client,"brain_dev",{
    mode:"hybrid",query:"quartz",limit:20,source_id:packet.source_id,...extra,
  },{cache,embedQuery:async()=>vector(0),scorePassages:async(_,texts)=>texts.map(()=>0)});
  await client.query("begin isolation level repeatable read read only");
  try {
    const ordinary=await run({});
    assert.equal(ordinary.next_offset,null);
    const wide=await run({wide:true});
    assert.deepEqual(wide.hits.slice(0,10),ordinary.hits.slice(0,10));
    assert.equal(wide.hits[10].id,weak);
    assert.equal(wide.next_offset,20);
    const tail=await run({wide:true,offset:20});
    assert.equal(tail.next_offset,null);
    assert.deepEqual([...wide.hits,...tail.hits].map(h=>h.id).sort(),[...words,weak].sort());
    assert.deepEqual(await run({}),ordinary);
    const ranked=await run({rerank:true,wide:true});
    assert.deepEqual(ranked.hits,wide.hits);
    assert.deepEqual((await run({rerank:true})).hits,ordinary.hits);
    assert.deepEqual((await run({wide:true,rerank:true,limit:5,offset:9})).hits,ranked.hits.slice(9,14));
    assert.equal((await run({wide:true,role:"assistant"})).hits.length,0);
    assert.equal((await run({wide:true,until:"2020-01-01T00:00:00Z"})).hits.length,0);
    for (const args of [{mode:"literal"},{mode:"episodes"},{per_episode:2}]) {
      await assert.rejects(run({wide:true,...args}),{code:"invalid"});
    }
  } finally { await client.query("rollback"); }
});

test("wide search keeps a leading semantic citation even when the wider keyword list finds its episode",async t=>{
  const {db,packet,options}=await setup(t,2);
  const client=db.client;
  await client.query("drop index brain_dev.evidence_embedding_idx");
  const vector=[1,...Array(767).fill(0)];
  const insert=async(key,text)=>{
    packet.source_key=key;
    packet.messages[0].text=text;
    packet.messages[1].text="silica";
    return importTransfer(client,"brain_dev",packet,options);
  };
  const {evidence_ids:[lexical,semantic]}=await insert("overlap","quartz");
  await client.query("update brain_dev.evidence set embedding=$1 where id=$2",[JSON.stringify(vector),semantic]);
  for (let i=0;i<30;i++) await insert("strong-"+i,"quartz quartz quartz");
  const run=async wide=>{
    const hits=[];
    let offset=0;
    do {
      const page=await searchArchive(client,"brain_dev",{mode:"hybrid",query:"quartz",wide,limit:7,offset},
        {embedQuery:async()=>vector});
      hits.push(...page.hits);
      offset=page.next_offset;
      assert.ok(hits.length<=39);
    } while (offset!==null);
    return hits;
  };
  const standard=await run(false);
  const wide=await run(true);
  assert.equal(standard.length,21);
  assert.equal(standard[2].id,semantic);
  assert.deepEqual(wide.slice(0,10),standard.slice(0,10));
  assert.equal(wide.length,31);
  assert.equal(new Set(wide.map(h=>h.episode_id)).size,31);
  assert.ok(!wide.some(h=>h.id===lexical));

  // Push the original semantic citation beyond ten. A later keyword
  // match from that same conversation must not replace it there either.
  for (let i=0;i<8;i++) {
    const {evidence_ids:[id]}=await insert("neighbor-"+i,"chalcedony");
    await client.query("update brain_dev.evidence set embedding=$1 where id=$2",[JSON.stringify(vector),id]);
  }
  await client.query("update brain_dev.evidence set embedding=$1 where id=$2",[
    JSON.stringify([1,0.3,...Array(766).fill(0)]),semantic,
  ]);
  assert.ok((await run(false)).findIndex(h=>h.id===semantic)>=10);
  const later=await run(true);
  assert.ok(later.some(h=>h.id===semantic));
  assert.ok(!later.some(h=>h.id===lexical));
});

test("wide event ranking uses visible openings without returning them or crossing filters", async t => {
  const {db,packet,options}=await setup(t,2);
  const openings=new Map();
  for (let i=0;i<4;i++) {
    // Untyped random UUIDs can trigger sensitive identifier rejection.
    packet.source_key="visible-opening-"+i;
    packet.messages[0].text="Opening "+i+" "+ "x".repeat(750);
    packet.messages[1].text="Quartz samples "+i;
    packet.messages[1].at="2026-09-25T00:00:00.000Z";
    const {evidence_ids}=await importTransfer(db.client,"brain_dev",packet,options);
    if (i===0) await db.client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[evidence_ids[0]]);
    openings.set(packet.messages[1].text,i===0 ? packet.messages[1].text : packet.messages[0].text.slice(0,700));
  }
  const calls=[];
  const deps={cache:new Map(),embedQuery:async()=>[1,...Array(767).fill(0)],
    scorePassages:async(_,texts)=>{
      calls.push(texts);
      const openingPass=texts.some(text=>text.startsWith("Opening "));
      return texts.map((_,i)=>openingPass && i===3 ? 12 : 0);
    }};
  const input={query:"How many quartz samples did I buy?",mode:"hybrid",wide:true,rerank:true};
  const search=opts=>searchArchive(db.client,"brain_dev",{...input,...opts},deps);
  const {hits}=await search({rerank:false});
  assert.equal(hits.length,4);
  // The cache key includes transaction state, and unrelated commits can
  // advance pg_current_snapshot() between autocommit statements.
  await db.client.query("begin isolation level repeatable read read only");
  const page=await search();
  assert.deepEqual(calls,[hits.map(h=>h.text),hits.map(h=>openings.get(h.text))]);
  assert.deepEqual(page.hits,[hits[0],hits[3],hits[1],hits[2]]);
  assert.doesNotMatch(JSON.stringify(page),/Opening/);
  assert.deepEqual(await search(),page);
  assert.equal(calls.length,2);
  await db.client.query("rollback");
  for (const opts of [{role:"assistant"},{from:"2026-09-24T12:00:00Z"},{wide:false},{query:"Quartz samples"}]) {
    calls.length=0;
    await search(opts);
    assert.deepEqual(calls,[hits.map(h=>h.text)]);
  }
});

test("wide ranking ignores unverified speaker names and redacted openings", async t=>{
  const {db,packet}=await setup(t,2);
  for (const [speaker,reason] of [["tony",null],["user",null],["tony","sensitive"]]) {
    const quote=reason ? "[REDACTED:sensitive]" : "Unknown author";
    const source=reason
      ? (await db.client.query("insert into brain_dev.sources(kind,label) values('codex_session',$1) returning id",[randomUUID()])).rows[0].id
      : packet.source_id;
    const raw=quote+" quartz";
    const {rows:[{id}]}=await db.client.query("insert into brain_dev.episodes(source_id,raw) values($1,$2) returning id",[source,raw]);
    await db.client.query(`insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset,redaction_reason)
      values ($1,$2,$3,0,$4,$5), ($1,'quartz','assistant',$6,$7,null)`,
    [id,quote,speaker,quote.length,reason,quote.length+1,raw.length]);
  }
  const calls=[];
  await searchArchive(db.client,"brain_dev",{mode:"hybrid",query:"When did I buy quartz?",wide:true,rerank:true},{
    embedQuery:async()=>[1,...Array(767).fill(0)],
    scorePassages:async(_,texts)=>{calls.push(texts);return texts.map(()=>0);},
  });
  assert.deepEqual(calls,[["quartz","quartz","quartz"]]);
});

test("wide event ranking compares user openings to the first five other than self", async t=>{
  const {db,packet,options}=await setup(t,2);
  const ids=new Map();
  for (let i=0;i<8;i++) {
    packet.source_key="opening-similarity-"+i;
    packet.messages[0].text="Topic "+i;
    packet.messages[1].text="Quartz collection "+i;
    const {evidence_ids}=await importTransfer(db.client,"brain_dev",packet,options);
    ids.set(evidence_ids[1],evidence_ids[0]);
  }
  const input={query:"How many quartz samples did I buy?",mode:"hybrid",wide:true,rerank:true};
  const vector=(x,y,z)=>[x,y,z,...Array(765).fill(0)];
  const deps={embedQuery:async()=>vector(1,0,0),scorePassages:async(_,texts)=>texts.map(()=>0)};
  const {hits}=await searchArchive(db.client,"brain_dev",input,deps);
  assert.equal(hits.length,8);
  const setVector=(i,v)=>db.client.query("update brain_dev.evidence set embedding=$1 where id=$2",
    [JSON.stringify(v),ids.get(hits[i].id)]);
  // Query and openings are orthogonal. Opening vectors alone establish
  // similarity. The zero vector and missing embedding must be ignored.
  await setVector(0,vector(0,2,0));
  await setVector(1,vector(0,0,1));
  await setVector(2,vector(0,1,0));
  await setVector(3,vector(0,0,0));
  await setVector(5,vector(0,3,0));
  await setVector(6,vector(0,0,1));
  await setVector(7,vector(0,0,1));
  const scored=[];
  const measured={query:async(...args)=>{
    const result=await db.client.query(...args);
    scored.push(...result.rows.map(r=>r.opening_similarity));
    return result;
  }};
  const ranked=await searchArchive(measured,"brain_dev",input,deps);
  assert.deepEqual(ranked.hits,[0,5,1,2,3,4,6,7].map(i=>hits[i]));
  assert.deepEqual(scored,[0.5,0,0.5,null,null,2/3,1/3,1/3]);
  const cache=new Map();
  const scoped={...input,source_id:packet.source_id};
  for (const limit of [5,3]) {
    const page=await searchArchive(db.client,"brain_dev",{...scoped,limit},{...deps,cache});
    assert.deepEqual(page.hits,ranked.hits.slice(0,limit));
  }
  for (const opts of [{role:"assistant"},{wide:false},{query:"quartz samples"}]) {
    const page=await searchArchive(db.client,"brain_dev",{...input,...opts},deps);
    assert.deepEqual(page.hits,hits);
  }
  // One comparable opening cannot establish a shared topic.
  await setVector(1,vector(0,0,0));
  await setVector(2,vector(0,0,0));
  scored.length=0;
  const sparse=await searchArchive(measured,"brain_dev",input,deps);
  assert.deepEqual(scored,Array(8).fill(null));
  assert.deepEqual(sparse.hits,hits);
});

test("blend reorders the same eligible wide citations, pages consistently and isolates caches",async t=>{
  const {db,packet,options}=await setup(t,1);
  const client=db.client;
  const vector=y=>[1,y,...Array(766).fill(0)];
  async function add(name,text,y) {
    packet.source_key=name;
    packet.messages[0].text=text;
    const {evidence_ids:[id]}=await importTransfer(client,"brain_dev",packet,options);
    if (y!==null) await client.query("update brain_dev.evidence set embedding=$1 where id=$2",[JSON.stringify(vector(y)),id]);
    return id;
  }
  const keyword=await add("exact","quartz quartz",null);
  const both=await add("semantic","quartz",0);
  const related=await add("weak","mineral",2);
  const hidden=await add("hidden","quartz quartz quartz",0);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[hidden]);
  const cache=new Map();
  const run=extra=>searchArchive(client,"brain_dev",{
    query:"quartz",mode:"blend",source_id:packet.source_id,...extra,
  },{cache,embedQuery:async()=>vector(0),scorePassages:async(_,texts)=>texts.map(()=>0)});
  await client.query("begin isolation level repeatable read read only");
  try {
    const wide=await run({mode:"hybrid",wide:true});
    assert.equal(wide.hits[0].id,keyword);
    const result=await run({});
    assert.equal(result.hits[0].id,both);
    assert.deepEqual(new Set(result.hits),new Set(wide.hits));
    assert.deepEqual(new Set(result.hits.map(r=>r.id)),new Set([keyword,both,related]));
    const first=await run({limit:1});
    assert.equal(first.next_offset,1);
    assert.deepEqual([...first.hits,...(await run({offset:first.next_offset})).hits],result.hits);
    assert.deepEqual(await run({mode:"hybrid",wide:true}),wide);
    assert.deepEqual((await run({rerank:true})).hits[0],result.hits[0]);
    for (const filters of [{role:"assistant"},{until:"2020-01-01T00:00:00Z"},{source_id:randomUUID()}]) {
      assert.deepEqual((await run(filters)).hits,[]);
    }
    await assert.rejects(run({per_episode:2}),{code:"invalid"});
  } finally {await client.query("rollback");}
});

test("blend keeps nearest-first order without keywords and handles uniform and missing vectors",async t=>{
  const {db,packet,options}=await setup(t,1);
  const vector=y=>[1,y,...Array(766).fill(0)];
  const ids=[];
  for (const [i,y] of [0,0.1,0.2,1.7,2.1].entries()) {
    packet.source_key="blend-"+i;
    packet.messages[0].text="basalt";
    const {evidence_ids:[id]}=await importTransfer(db.client,"brain_dev",packet,options);
    ids.push(id);
    await db.client.query("update brain_dev.evidence set embedding=$1 where id=$2",[JSON.stringify(vector(y)),id]);
  }
  const run=async query=>(await searchArchive(db.client,"brain_dev",{
    query,mode:"blend",source_id:packet.source_id,
  },{embedQuery:async()=>vector(0)})).hits.map(h=>h.id);
  assert.deepEqual(await run("mineral"),ids);
  await db.client.query("update brain_dev.evidence set embedding=$1",[JSON.stringify(vector(0))]);
  assert.deepEqual(await run("basalt"),[...ids].sort());
  await db.client.query("update brain_dev.evidence set embedding=null");
  assert.deepEqual(await run("basalt"),[...ids].sort());
  assert.deepEqual(await run("mineral"),[]);
});

test("neutral blend favors adjacent distinct clues over scattered and repeated matches",async t=>{
  const {db,packet,options}=await setup(t,3);
  const client=db.client;
  const add=async(key,texts)=>{
    packet.source_key=key;
    packet.messages.forEach((m,i)=>{m.text=texts[i];});
    return importTransfer(client,"brain_dev",packet,options);
  };
  const scattered=await add("scattered",["quartz","unrelated","ocean"]);
  const close=await add("close",["quartz","ocean","unrelated"]);
  const repeated=await add("repeated",["quartz","quartz","unrelated"]);
  const run=extra=>searchArchive(client,"brain_dev",{
    query:"quartz ocean",mode:"blend",...extra,
  },{embedQuery:async()=>[1,...Array(767).fill(0)]});
  const wide=await run({mode:"hybrid",wide:true});
  assert.equal(wide.hits[0].episode_id,scattered.episode_id);
  const blend=await run({});
  assert.equal(blend.hits[0].episode_id,close.episode_id);
  assert.deepEqual(new Set(blend.hits),new Set(wide.hits));
  assert.equal(blend.hits.at(-1).episode_id,repeated.episode_id);
  assert.equal((await run({query:"my quartz ocean"})).hits[0].episode_id,scattered.episode_id);
  assert.equal((await run({role:"user"})).hits[0].episode_id,scattered.episode_id);
  const hide=id=>client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[id]);
  await hide(scattered.evidence_ids[1]);
  assert.equal((await run({})).hits[0].episode_id,close.episode_id);
  await hide(close.evidence_ids[1]);
  const after=await run({});
  assert.equal(after.hits[0].episode_id,scattered.episode_id);
  assert.ok(after.hits.every(hit=>hit.id!==close.evidence_ids[1]));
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
  const embedQuery=async()=>[1,...Array(767).fill(0)];
  for (const mode of ["episodes","hybrid","blend"]) {
    const search=async(query,extra={})=>(await searchArchive(db.client,"brain_dev",
      {query,mode,...extra},{embedQuery})).hits.map(h=>h.id);
    const ordered=await search("year ceramic");
    assert.deepEqual(ordered,[rare.evidence_ids[0],...others.map(r=>r.evidence_ids[0]).sort()]);
    assert.deepEqual(await search("years year ceramic ceramics",{source_id:packet.source_id}),ordered);
    assert.deepEqual(await search("years ceramic",{source_id:packet.source_id,role:"user"}),[...ordered.slice(1),ordered[0]]);
    assert.deepEqual(await search("year ceramic",{role:"assistant"}),others.map(r=>r.evidence_ids[1]).sort());
  }
});

test("deep local caps keep the first forty ordinary candidates and paginate extra messages",async t=>{
  const {db,packet,options}=await setup(t,14);
  packet.messages.forEach((m,i)=>{m.text="rare quartz sample "+i;});
  const main=await importTransfer(db.client,"brain_dev",packet,options);
  const vector=[1,...Array(767).fill(0)];
  await db.client.query("update brain_dev.evidence set embedding=$1::vector where id=any($2::uuid[])",
    [JSON.stringify(vector),main.evidence_ids]);
  for (let i=0;i<8;i++) {
    packet.source_key="other-"+i;
    packet.messages.forEach((m,j)=>{m.text="quartz "+i+" "+j;});
    await importTransfer(db.client,"brain_dev",packet,options);
  }
  const cache=new Map();
  async function pages(mode,per_episode,limit,extra={}) {
    const hits=[];
    let offset=0;
    do {
      const page=await searchArchive(db.client,"brain_dev",{
        query:"rare quartz sample",mode,limit,per_episode,offset,...extra,
      },{cache,embedQuery:async()=>vector});
      hits.push(...page.hits);
      offset=page.next_offset;
      assert.ok(offset===null || (offset===hits.length && hits.length<=108));
    } while (offset!==null);
    assert.equal(new Set(hits.map(h=>h.id)).size,hits.length);
    return hits;
  }
  for (const mode of ["episodes","hybrid"]) {
    const old=await pages(mode,5,20);
    const deep=await pages(mode,12,20);
    assert.equal(old.length,45);
    assert.equal(deep.length,108);
    assert.deepEqual(deep.slice(0,40),old.slice(0,40));
    assert.deepEqual(await pages(mode,12,13),deep);
    const filtered=await pages(mode,12,20,{role:"assistant"});
    assert.equal(filtered.length,63);
    assert.ok(filtered.every(h=>h.role==="assistant"));
    assert.deepEqual(await pages(mode,12,20,{source_id:randomUUID()}),[]);
    assert.equal((await pages(mode,6,20)).length,54);
  }
});

test("personal history reorders only deep hybrid citations beyond forty, including cached pages",async t=>{
  const {db,packet,options}=await setup(t,12);
  for (let i=0;i<10;i++) {
    packet.source_key="quartz-"+i;
    packet.messages.forEach((m,j)=>{m.text=j===0 ? "quartz" : "buy quartz samples";});
    await importTransfer(db.client,"brain_dev",packet,options);
  }
  const cache=new Map();
  const deps={cache,embedQuery:async()=>[1,...Array(767).fill(0)],scorePassages:async(_,texts)=>texts.map(()=>0)};
  const ordinary="I buy quartz samples";
  const past="Did I buy quartz samples?";
  async function pages(query,limit,extra={}) {
    const hits=[];
    let offset=0;
    do {
      const page=await searchArchive(db.client,"brain_dev",{
        query,mode:"hybrid",limit,per_episode:12,offset,rerank:true,...extra,
      },deps);
      hits.push(...page.hits);
      offset=page.next_offset;
      assert.ok(offset===null || (offset===hits.length && hits.length<=120));
    } while (offset!==null);
    return hits.map(h=>[h.id,h.role,h.ordinal]);
  }
  // These queries have identical search terms, intent and mock vectors.
  const control=await pages(ordinary,20);
  const ranked=await pages(past,20);
  assert.equal(control.length,120);
  assert.deepEqual(ranked.slice(0,40),control.slice(0,40));
  assert.deepEqual([...ranked].sort(),[...control].sort());
  const rankSum=(list,find)=>list.reduce((total,[,role,ordinal],i)=>
    total+(i>=40 && find(role,ordinal) ? i : 0),0);
  assert.ok(rankSum(ranked,(_,o)=>o===0)<rankSum(control,(_,o)=>o===0));
  assert.ok(rankSum(ranked,r=>r==="assistant")>rankSum(control,r=>r==="assistant"));
  assert.deepEqual(await pages(past,13),ranked);
  assert.deepEqual(await pages(ordinary,20),control);
  assert.deepEqual((await pages("When did I buy quartz samples?",17)).slice(40),ranked.slice(40));
  for (const extra of [{rerank:false},{per_episode:5},{role:"assistant"}]) {
    assert.deepEqual(await pages(past,20,extra),await pages(ordinary,20,extra));
  }
});

test("deep history admits a weaker user opening only with a matching turn and a free slot",async t=>{
  const {db,packet,options}=await setup(t,9);
  const vector=x=>[x,Math.sqrt(1-x*x),...Array(766).fill(0)];
  const embed=(id,x)=>db.client.query("update brain_dev.evidence set embedding=$1 where id=$2",
    [JSON.stringify(vector(x)),id]);
  const deps={cache:new Map(),embedQuery:async()=>vector(1),scorePassages:async(_,texts)=>texts.map(()=>0)};
  async function pages(limit,extra={}) {
    const ids=[];
    let offset=0;
    do {
      const page=await searchArchive(db.client,"brain_dev",{
        query:"Did I buy quartz samples?",mode:"hybrid",limit,per_episode:12,offset,rerank:true,...extra,
      },deps);
      ids.push(...page.hits.map(h=>h.id));
      offset=page.next_offset;
      assert.ok(offset===null || (offset===ids.length && offset<=90));
    } while (offset!==null);
    assert.equal(new Set(ids).size,ids.length);
    return ids;
  }
  const openings=[];
  for (let i=0;i<10;i++) {
    packet.source_key="opening-"+i;
    packet.messages.forEach((m,j)=>{
      m.text=j ? "buy quartz samples" : "a new collection";
      m.at=j ? "2026-09-25T00:00:00Z" : "2026-09-24T00:00:00Z";
    });
    const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
    openings.push(ids[0]);
    await embed(ids[0],i===2 ? 0.31 : 0.41);
    if (i!==1) await embed(ids[2],0.6);
    if (i===0) assert.equal((await pages(20)).length,8);
  }
  const control=await pages(20,{query:"I buy quartz samples"});
  const ranked=await pages(20);
  assert.equal(control.length,80);
  assert.deepEqual(ranked.slice(0,40),control.slice(0,40));
  assert.deepEqual(ranked.filter(id=>openings.includes(id)).sort(),[openings[0],...openings.slice(3)].sort());
  assert.deepEqual(ranked.filter(id=>!openings.includes(id)).sort(),[...control].sort());
  assert.deepEqual(await pages(13),ranked);
  assert.deepEqual(await pages(17,{source_id:packet.source_id}),ranked);
  assert.deepEqual((await pages(20,{from:"2026-09-25T00:00:00Z"})).sort(),[...control].sort());
  for (const extra of [{per_episode:8},{role:"assistant"},{rerank:false},{source_id:randomUUID()}]) {
    assert.ok(!(await pages(20,extra)).some(id=>openings.includes(id)));
  }
  // A speaker label on its own does not establish authorship.
  for (const reason of [null,"sensitive"]) {
    const source=reason
      ? (await db.client.query("insert into brain_dev.sources(kind,label) values('codex_session',$1) returning id",[randomUUID()])).rows[0].id
      : packet.source_id;
    const quote=reason ? "[REDACTED:sensitive]" : "Someone else";
    const raw=quote+" buy quartz samples";
    const {rows:[{id}]}=await db.client.query("insert into brain_dev.episodes(source_id,raw) values($1,$2) returning id",[source,raw]);
    const opening=randomUUID();
    await db.client.query(`insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset,redaction_reason,embedding)
      values ($1,$2,$3,'tony',0,$4,$5,$6), ($7,$2,'buy quartz samples','assistant',$8,$9,null,$10)`,
    [opening,id,quote,quote.length,reason,JSON.stringify(vector(0.41)),randomUUID(),quote.length+1,raw.length,JSON.stringify(vector(0.7))]);
    assert.ok(!(await pages(20)).includes(opening));
  }
});

function historyPages(client) {
  const deps={cache:new Map(),embedQuery:async()=>[1,...Array(767).fill(0)],scorePassages:async(_,texts)=>texts.map(()=>0)};
  return async (query,limit=20,extra={})=>{
    const hits=[];
    let offset=0;
    do {
      const page=await searchArchive(client,"brain_dev",{
        query,mode:"hybrid",limit,per_episode:12,offset,rerank:true,...extra,
      },deps);
      hits.push(...page.hits);
      offset=page.next_offset;
      assert.ok(offset===null || (offset===hits.length && offset<=120));
    } while (offset!==null);
    const ids=hits.map(h=>h.id);
    assert.equal(new Set(ids).size,ids.length);
    return ids;
  };
}

test("personal money questions prefer explicit currency on later pages only",async t=>{
  const {db,packet,options}=await setup(t,10);
  const amounts=new Set();
  for (let i=0;i<10;i++) {
    packet.source_key="amount-"+i;
    packet.messages.forEach((m,j)=>{
      const amount=j===1 ? (i%2 ? "$150" : "150 dollars") : "150 items";
      m.text="quartz order "+amount;
    });
    const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
    amounts.add(ids[1]);
  }
  const pages=historyPages(db.client);
  const control=await pages("Did I get a quartz order?");
  const query="How much money did I get for a quartz order?";
  const ranked=await pages(query);
  assert.equal(control.length,100);
  assert.deepEqual(ranked.slice(0,40),control.slice(0,40));
  assert.deepEqual(ranked.filter(id=>!amounts.has(id)),control.filter(id=>!amounts.has(id)));
  assert.deepEqual(ranked.filter(id=>amounts.has(id)),control.filter(id=>amounts.has(id)));
  assert.ok([...amounts].some(id=>ranked.indexOf(id)<control.indexOf(id)));
  assert.deepEqual(await pages(query,13),ranked);
  assert.deepEqual(await pages("How much time did I get for a quartz order?"),control);
});

test("a timeline can add one eligible dated report after forty without crowding out an opening",async t=>{
  const {db,packet,options}=await setup(t,12);
  const embed=(id,x)=>db.client.query("update brain_dev.evidence set embedding=$1 where id=$2",
    [JSON.stringify([x,Math.sqrt(1-x*x),...Array(766).fill(0)]),id]);
  const pages=historyPages(db.client);
  const expected=[],weak=[];
  for (let i=0;i<10;i++) {
    packet.source_key="date-"+i;
    packet.messages.forEach((m,j)=>{
      m.text=["unrelated","yesterday","arrived today","now","last week"][j] ?? "quartz";
      m.at=j<5 ? "2026-09-24T00:00:00Z" : "2026-09-25T00:00:00Z";
    });
    const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
    if (i!==1) await embed(ids[6],0.7);
    if (i===0) await embed(ids[0],0.36);
    weak.push([ids[1],0.44]);
    weak.push([ids[2],i===2 ? 0.39 : 0.43]);
    weak.push([ids[4],i===2 ? 0.36 : 0.42]);
    if (i>2) expected.push(ids[2]);
  }
  const ordinary="Did I buy quartz?";
  const timeline="When did I buy quartz?";
  const control=await pages(timeline);
  for (const [id,x] of weak) await embed(id,x);
  const other=await pages(ordinary);
  assert.equal(other.length,71);
  assert.equal(control.length,71);
  const ranked=await pages(timeline);
  assert.deepEqual(ranked.slice(0,40),control.slice(0,40));
  assert.deepEqual(ranked.filter(id=>!expected.includes(id)),control);
  assert.deepEqual(ranked.filter(id=>expected.includes(id)).sort(),expected.sort());
  assert.deepEqual(await pages(timeline,13),ranked);
  assert.deepEqual(await pages(ordinary),other);
  for (const extra of [{per_episode:7},{role:"assistant"},{from:"2026-09-25T00:00:00Z"}]) {
    assert.ok(!(await pages(timeline,20,extra)).some(id=>expected.includes(id)));
  }
});

test("passage search ranks individual messages and excludes withdrawn or ineligible neighbors",async t=>{
  const {db,packet,options}=await setup(t,6);
  const {client}=db;
  const vector=y=>[1,y,...Array(766).fill(0)];
  const texts=["quartz quartz","rare mineral","quartz","quartz","quartzy","rock sample"];
  packet.messages.forEach((m,i)=>m.text=texts[i]);
  const {evidence_ids:ids}=await importTransfer(client,"brain_dev",packet,options);
  for (const [i,y] of [null,0.2,0,0,0.4,3].entries()) {
    if (y!==null) await client.query("update brain_dev.evidence set embedding=$1 where id=$2",[JSON.stringify(vector(y)),ids[i]]);
  }
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[3]]);
  const cache=new Map();
  const run=async (extra={})=>searchArchive(client,"brain_dev",{
    mode:"passages",query:"quartz",source_id:packet.source_id,...extra,
  },{cache,embedQuery:async()=>vector(0)});
  const ranked=page=>page.hits.map(h=>h.id);
  const masked="[REDACTED:sensitive]";
  const {rows:[{id:episode}]}=await client.query(
    "insert into brain_dev.episodes(source_id,raw) values($1,$2) returning id",[packet.source_id,masked]);
  await client.query(`insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset,redaction_reason,embedding)
    values ($1,$2,'tony',0,$3,'sensitive',$4)`,[episode,masked,masked.length,JSON.stringify(vector(0))]);
  await client.query("begin isolation level repeatable read read only");
  try {
    const hybrid=await run({mode:"hybrid"});
    const result=await run();
    assert.equal(result.hits[0].id,ids[2]);
    assert.deepEqual(new Set(ranked(result)),new Set([ids[0],ids[1],ids[2],ids[4]]));
    assert.deepEqual(await run({mode:"hybrid"}),hybrid);
    assert.equal(hybrid.hits.length,1);
    const first=await run({limit:2});
    assert.equal(first.next_offset,2);
    assert.deepEqual([...first.hits,...(await run({offset:2})).hits],result.hits);
    assert.deepEqual(ranked(await run({role:"assistant"})),[ids[1]]);
    assert.deepEqual(ranked(await run({from:"2026-09-23T00:00:00Z"})),[ids[0]]);
    assert.deepEqual(ranked(await run({source_id:randomUUID()})),[]);
    assert.deepEqual(ranked(await run({query:"redacted sensitive"})),[ids[2],ids[4],ids[1]]);
    // A slight user preference can put a less similar user message second.
    assert.deepEqual(ranked(await run({query:"gemstone",source_id:undefined})),[ids[2],ids[4],ids[1]]);
    assert.deepEqual(ranked(await run({query:"What did you suggest about gemstones?"})),[ids[1],ids[2],ids[4]]);
    for (const extra of [{wide:true},{per_episode:1},{rerank:true}]) await assert.rejects(run(extra),{code:"invalid"});
  } finally { await client.query("rollback"); }
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[2]]);
  assert.deepEqual(new Set(ranked(await run())),new Set([ids[0],ids[1],ids[4]]));
});

test("passage search balances detail with keyword evidence missing embeddings",async t=>{
  const {db,packet,options}=await setup(t,5);
  const {client}=db;
  const vector=y=>[1,y,...Array(766).fill(0)];
  const texts=["quartz","quartz sample", "quartz specimen color grade streak hardness luster crystal fracture durable transparent vein deposit glass sediment mineral geology density", "quartz grain","quartz"];
  packet.messages.forEach((m,i)=>m.text=texts[i]);
  const {evidence_ids:ids}=await importTransfer(client,"brain_dev",packet,options);
  for (const [i,y] of [0,0.3,0.45,0.1,0.2].entries()) {
    await client.query("update brain_dev.evidence set embedding=$1 where id=$2",[JSON.stringify(vector(y)),ids[i]]);
  }
  const run=async (options={},y=0)=>(await searchArchive(client,"brain_dev",{
    query:"quartz",mode:"passages",source_id:packet.source_id,...options,
  },{embedQuery:async()=>vector(y)})).hits.map(h=>h.id);
  assert.equal((await run())[0],ids[2]);
  assert.equal((await run({query:"mineralogy"}))[0],ids[2]);
  assert.equal((await run({source_id:undefined}))[0],ids[2]);
  await client.query("update brain_dev.evidence set embedding=null where speaker='assistant'");
  assert.equal((await run())[0],ids[0]);
  assert.equal((await run({role:"user"}))[0],ids[2]);
  const advice={query:"What did you say about quartz sample?"};
  assert.equal((await run(advice))[0],ids[0]);
  assert.equal((await run(advice,-0.8))[0],ids[1]);
  await client.query("update brain_dev.evidence set embedding=null");
  assert.equal((await run({query:"quartz specimen"}))[0],ids[2]);
  assert.deepEqual(await run({query:"unrelated"}),[]);
});

test("passage detail stops increasing at 24 distinct terms and ignores repeats",async t=>{
  const {db,packet,options}=await setup(t,5);
  const words=Array.from({length:80},(_,i)=>"signal"+i);
  const vector=y=>[1,y,...Array(766).fill(0)];
  for (const [i,m] of packet.messages.entries()) {
    m.text=i===0 ? "signal0 ".repeat(80) : words.slice(0,i===2?24:80).join(" ");
  }
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  for (const [i,y] of [0,0.3,0.2,0.3,0.25].entries()) {
    await db.client.query("update brain_dev.evidence set embedding=$1 where id=$2",[JSON.stringify(vector(y)),ids[i]]);
  }
  const result=await searchArchive(db.client,"brain_dev",{
    query:"signal0",mode:"passages",role:"user",
  },{embedQuery:async()=>vector(0)});
  assert.deepEqual(result.hits.map(h=>h.id),[ids[2],ids[4],ids[0]]);
});

test("brief passages shorten only the first page and preserve every eligible citation",async t=>{
  const {db,packet,options}=await setup(t,15);
  const {client}=db;
  const vector=y=>[1,y,...Array(766).fill(0)];
  packet.messages.forEach((m,i)=>m.text=i===0?"quartz moved":i===2?"yes quartz":"quartz");
  const {evidence_ids:ids}=await importTransfer(client,"brain_dev",packet,options);
  for (const [i,id] of ids.entries()) {
    await client.query("update brain_dev.evidence set embedding=$1 where id=$2",
      [JSON.stringify(vector(i===0?0.2:i===2?0:1+i/20)),id]);
  }
  const cache=new Map();
  const run=(extra={},saved=cache)=>searchArchive(client,"brain_dev",{
    query:"quartz",mode:"passages",source_id:packet.source_id,brief:true,limit:10,...extra,
  },{cache:saved,embedQuery:async()=>vector(0)});
  const ranks=p=>p.hits.map(h=>h.id);
  await client.query("begin isolation level repeatable read read only");
  try {
    const original=await run({brief:false});
    assert.equal(original.hits[0].id,ids[2]);
    const first=await run();
    assert.deepEqual(ranks(first),[ids[0],ids[2]]);
    assert.equal(first.next_offset,2);
    assert.deepEqual(await run({limit:1}),await run({limit:1},null));
    assert.equal((await run({limit:1})).next_offset,1);
    assert.deepEqual(await run(),first);
    assert.deepEqual(await run({brief:false}),original);
    const rest=await run({offset:first.next_offset,limit:13});
    assert.equal(rest.next_offset,null);
    assert.deepEqual(rest,await run({offset:2,limit:13},null));
    const all=[...ranks(first),...ranks(rest)];
    assert.deepEqual(new Set(all),new Set(ids));
    assert.deepEqual(all.slice(10),ranks(await run({offset:10,brief:false})));
    assert.deepEqual(ranks(await run({offset:9,limit:3})),all.slice(9,12));
    assert.deepEqual(ranks(await run({offset:1,limit:3})),all.slice(1,4));
    assert.ok((await run({role:"assistant"})).hits.every(h=>h.role==="assistant"));
    assert.ok(!JSON.stringify([...cache.values()]).includes("quartz"));
    await assert.rejects(run({mode:"hybrid"}),{code:"invalid"});
  } finally { await client.query("rollback"); }
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[2]]);
  assert.deepEqual(ranks(await run()),[ids[0]]);
  await client.query("update brain_dev.evidence set embedding=null where id=$1",[ids[4]]);
  assert.deepEqual(ranks(await run()),ranks(await run({brief:false})));
});

test("brief pages include a second conversation and keep other hits in stable order",async()=>{
  const {briefPassages}=await import("../scripts/lib/episode-search.mjs");
  const rows=[1,.83,.80,.76,.71,.62,.57,.55,.53,.50,.48].map((passage_score,id)=>({
    id,passage_score,quote:"meeting",gap:0,vocabulary:1,episode_id:"aaabcbbaaaa"[id],
    message:{role:id===2?"assistant":"user"},
  }));
  const run=(query="my meeting",input=rows)=>briefPassages(input,query,"personal");
  const ids=result=>result.rows.map(r=>r.id);
  const page=run();
  assert.equal(page.firstPageSize,2);
  assert.deepEqual(ids(page),[0,3,1,2,4,5,6,7,8,9,10]);
  const reply=run("what did you tell me about my meeting?");
  assert.equal(reply.firstPageSize,3);
  assert.deepEqual(ids(reply),[0,2,3,1,4,5,6,7,8,9,10]);
  const unverified=rows.with(2,{...rows[2],message:{role:"unknown"}});
  assert.deepEqual(ids(run("did you mention my meeting?",unverified)),ids(page));
  const peer=rows.with(5,{...rows[5],passage_score:.67});
  assert.deepEqual(ids(run("my meeting",peer)),[0,3,5,1,2,4,6,7,8,9,10]);
  assert.deepEqual(run("my meeting",rows.map(r=>({...r,gap:1}))).firstPageSize,null);
});

test("brief search brings a later conversation forward before paging and rechecks visibility",async t=>{
  const {db,packet,options}=await setup(t,4);
  const {client}=db;
  const vector=y=>[1,y,...Array(766).fill(0)];
  for (const m of packet.messages) m.text="quartz sample";
  const {evidence_ids:ids}=await importTransfer(client,"brain_dev",packet,options);
  const next={...packet,source_key:"synthetic-day-2",messages:[{...packet.messages[0],text:"quartz update"}]};
  const {evidence_ids:[change]}=await importTransfer(client,"brain_dev",next,options);
  for (const [i,id] of [...ids,change].entries()) {
    const y=[0,1.5,.72,2,1][i];
    await client.query("update brain_dev.evidence set embedding=$1 where id=$2",[JSON.stringify(vector(y)),id]);
  }
  const cache=new Map();
  const run=async(extra={})=>searchArchive(client,"brain_dev",{
    query:"quartz",mode:"passages",source_id:packet.source_id,brief:true,...extra,
  },{cache,embedQuery:async()=>vector(0)});
  const ranked=result=>result.hits.map(h=>h.id);
  await client.query("begin isolation level repeatable read read only");
  try {
    const ordinary=ranked(await run({brief:false}));
    assert.deepEqual(ordinary.slice(0,3),[ids[0],ids[2],change]);
    const first=await run();
    assert.deepEqual(ranked(first),[ids[0],change]);
    assert.deepEqual(await run(),first);
    assert.deepEqual(ranked(await run({offset:first.next_offset})),ordinary.filter(id=>!ranked(first).includes(id)));
    assert.deepEqual(ranked(await run({offset:1,limit:2})),[change,ids[2]]);
    assert.ok(!ranked(await run({role:"assistant"})).includes(change));
  } finally { await client.query("rollback"); }
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[change]);
  assert.deepEqual(ranked(await run()),[ids[0]]);
});

test("contextual blend scores bounded visible neighbors and can change the leading citation",async t=>{
  const {db,packet,options}=await setup(t,5);
  const {client}=db;
  const anchors=[],before=[],after=[];
  for (let i=0;i<12;i++) {
    packet.source_key="window-"+i;
    packet.messages.forEach((m,j)=>m.text=["remote","before "+i,"quartz "+i,"after "+i,"far"][j]);
    packet.messages[2].at="2026-09-24T00:00:00.000Z";
    const {evidence_ids:ids}=await importTransfer(client,"brain_dev",packet,options);
    anchors.push(ids[2]);before.push(ids[1]);after.push(ids[3]);
  }
  const cache=new Map(),calls=[];
  const vector=[1,...Array(767).fill(0)];
  const run=(extra={},scorePassages=async(_,texts)=>{
    calls.push(texts);
    return texts.map((_,i)=>i===1?6:0);
  })=>searchArchive(client,"brain_dev",{
    mode:"blend",query:"quartz",contextual:true,limit:12,source_id:packet.source_id,...extra,
  },{cache,embedQuery:async()=>vector,scorePassages});
  const prior=await run({contextual:false});
  const best=anchors.indexOf(prior.hits[0].id);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[before[best]]);
  await client.query("begin isolation level repeatable read read only");
  try {
    const first=await run({limit:1});
    assert.equal(calls.length,1);
    assert.equal(calls[0].length,10);
    assert.equal(calls[0][0],"quartz "+best+"\nafter "+best);
    assert.ok(!JSON.stringify([...cache.values()]).includes("quartz"));
    const promoted=anchors.indexOf(prior.hits[1].id);
    assert.equal(calls[0][1],["before "+promoted,"quartz "+promoted,"after "+promoted].join("\n"));
    assert.deepEqual(first.hits,[prior.hits[1]]);
    const full=await run();
    assert.deepEqual([...first.hits,...(await run({offset:1,limit:11})).hits],full.hits);
    assert.deepEqual(full.hits.slice(2),prior.hits.slice(2));
    assert.deepEqual(await run({contextual:false}),prior);
    const count=calls.length;
    assert.deepEqual((await run({offset:10})).hits,prior.hits.slice(10));
    assert.equal(calls.length,count);
    for (const extra of [{role:"user"},{until:"2026-12-01T00:00:00Z"}]) {
      assert.equal((await run(extra)).hits.length,12);
      assert.equal(calls.at(-1).length,10);
      assert.ok(calls.at(-1).every(s=>/^quartz \d+$/.test(s)));
    }
    for (const extra of [{mode:"hybrid"},{mode:"literal"},{brief:true}]) {
      await assert.rejects(run(extra),{code:"invalid"});
    }
  } finally {await client.query("rollback");}
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[after[best]]);
  await run();
  assert.equal(calls.at(-1)[0],"quartz "+best);
  cache.clear();
  await assert.rejects(run({},async()=>[NaN]),{code:"unavailable"});
});

test("context excerpts keep long citations and bound adjacent text without changing ties",async()=>{
  const {rankContext}=await import("../scripts/lib/archive-rerank.mjs");
  const pair=["center","c".repeat(800)].map(quote=>({
    quote,preceding:"b".repeat(500),following:"a".repeat(500),blend_score:1,
  }));
  const same=await rankContext(pair,"query",async(_,texts)=>{
    assert.deepEqual(texts,["b".repeat(240)+"\ncenter\n"+"a".repeat(452),"c".repeat(700)]);
    return [3,3];
  });
  assert.deepEqual(same,pair);
  await assert.rejects(rankContext(pair,"query",async()=>[0,NaN]),/Invalid ranking scores/);
});

test("contextual blend does not score or cross a redacted neighbor",async t=>{
  const {db,packet}=await setup(t,1);
  const {client}=db;
  for (let i=0;i<2;i++) {
    const texts=["unrelated","[REDACTED:sensitive]","quartz "+i];
    const {rows:[{id}]}=await client.query(
      "insert into brain_dev.episodes(source_id,raw) values($1,$2) returning id",[packet.source_id,texts.join("\n")]);
    let pos=0;
    for (const [j,text] of texts.entries()) {
      await client.query(`insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset,redaction_reason)
        values ($1,$2,'tony',$3,$4,$5)`,[id,text,pos,pos+text.length,j===1?"sensitive":null]);
      pos+=text.length+1;
    }
  }
  let scored;
  await searchArchive(client,"brain_dev",{query:"quartz",mode:"blend",contextual:true},{
    embedQuery:async()=>[1,...Array(767).fill(0)],
    scorePassages:async(_,texts)=>{ scored=texts; return [0,0]; },
  });
  assert.deepEqual(scored.toSorted(),["quartz 0","quartz 1"]);
});

test("blend context returns attributed neighbors in one statement and leaves cached rankings alone", async t=>{
  const {db,packet,options}=await setup(t,7);
  const {client}=db;
  const anchors=new Map();
  for (let i=0;i<3;i++) {
    packet.source_key="inline-"+i;
    packet.messages.forEach((m,j)=>m.text=j===3?"quartz "+i:j===5?"z".repeat(511)+"\u{1F34F}end":"plain "+i+" "+j);
    const saved=await importTransfer(client,"brain_dev",packet,options);
    anchors.set(saved.evidence_ids[3],saved.evidence_ids);
  }
  let calls=0,scored=0;
  const measured={query(...args){ calls++;return client.query(...args); }};
  const cache=new Map();
  const run=extra=>searchArchive(measured,"brain_dev",{
    mode:"blend",contextual:true,query:"quartz",source_id:packet.source_id,limit:2,...extra,
  },{cache,embedQuery:async()=>[1,...Array(767).fill(0)],scorePassages:async(_,texts)=>{
    scored++;
    return texts.map((_,i)=>i);
  }});
  await client.query("begin isolation level repeatable read read only");
  try {
    const plain=await run();
    calls=0;
    const wide=await run({context:12});
    assert.equal(calls,1);
    assert.equal(wide.next_offset,2);
    assert.equal(scored,1);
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
    assert.equal(scored,1);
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
    assert.equal(scored,2);
    let attempts=0;
    const fallback={query(...args){
      if (++attempts===1) throw Object.assign(new Error("no projection"),{code:"42P01"});
      return client.query(...args);
    }};
    const replay=await searchArchive(fallback,"brain_dev",{
      query:"quartz",mode:"blend",context:12,contextual:true,source_id:packet.source_id,limit:2,
    },{cache,embedQuery:async()=>[1,...Array(767).fill(0)]});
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
  const run=()=>searchArchive(client,"brain_dev",{query:"quartz",mode:"blend",context:12},{
    cache,embedQuery:async()=>[1,...Array(767).fill(0)],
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
  const focused=await searchArchive(client,"brain_dev",{query:"quartz",mode:"blend",focus:8},{
    cache,embedQuery:async()=>[1,...Array(767).fill(0)],
  });
  assert.deepEqual(focused.hits[0].before.map(v=>v.relative_position),[-1]);
  assert.deepEqual(focused.hits[0].after.map(v=>v.relative_position),[1]);
  assert.equal(focused.hits[0].omitted_neighbors,0);
  assert.doesNotMatch(JSON.stringify(focused),/outside|sensitive|withdrawn/);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[3]]);
  assert.deepEqual((await run()).hits,[]);
});

test("combined blend scoring uses two views and never crosses a withdrawn turn",async t=>{
  const {db,packet,options}=await setup(t,5);
  const {client}=db;
  const saved=[];
  for (let i=0;i<3;i++) {
    packet.source_key="combined-"+i;
    packet.messages.forEach((m,j)=>m.text=["start","before","quartz","after","end"][j]+" "+i);
    saved.push(await importTransfer(client,"brain_dev",packet,options));
  }
  const cache=new Map(),calls=[];
  const run=(extra={})=>searchArchive(client,"brain_dev",{
    mode:"blend",contextual:true,rerank:true,query:"quartz",source_id:packet.source_id,limit:3,...extra,
  },{cache,embedQuery:async()=>[1,...Array(767).fill(0)],scorePassages:async(_,texts)=>{
    calls.push(texts);
    return texts.map((_,i)=>Number(i===(texts.some(s=>s.includes("start"))?1:0)));
  }});
  const plain=await run({rerank:false});
  const id=Number(plain.hits[0].text.slice(-1));
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[saved[id].evidence_ids[1]]);
  await client.query("begin isolation level repeatable read read only");
  try {
    cache.clear();
    calls.length=0;
    const original=await run({rerank:false});
    const changed=await run();
    assert.equal(calls.length,3);
    assert.deepEqual(calls[0],calls[2]);
    assert.deepEqual(calls[1].map(text=>text.split("\n").length).sort(),[3,5,5]);
    for(const texts of calls) assert.ok(!texts.join("\n").includes("start "+id));
    assert.equal(changed.hits[0].id,original.hits[1].id);
    assert.deepEqual((await run({limit:1})).hits,changed.hits.slice(0,1));
    assert.deepEqual(await run({rerank:false}),original);
    assert.equal(calls.length,3);
    await run({role:"user"});
    assert.equal(calls.length,4);
    assert.ok(calls[3].every(x=>x.startsWith("quartz") && !x.includes("\n")));
  } finally { await client.query("rollback"); }
});

test("single-hit contextual scoring only stops beyond the maximum remaining swing",async()=>{
  const {contextPage}=await import("../scripts/lib/archive-rerank.mjs");
  for (const n of [2,3,10]) for (const extended of [false,true]) {
    const bound=(extended?1.1:0.7)*Math.sqrt(2*n);
    for (const gap of [bound-0.001,bound,bound+0.001]) {
      const rows=Array.from({length:n},(_,i)=>({quote:"x",following:["a","b"],blend_score:i?0:gap}));
      let calls=0;
      const score=async()=>{ calls++; return rows.map((_,i)=>[-1,1][i]??0); };
      const short=await contextPage(rows,"query",score,{extended,firstOnly:true});
      assert.equal(calls,gap>bound?0:extended?2:1);
      const full=await contextPage(rows,"query",score,{extended});
      assert.equal(short.rows[0],full.rows[0]);
      if (gap<bound) assert.equal(short.rows[0],rows[1]);
    }
  }
  const rows=[0,1].map(()=>({quote:"x",preceding:["a","b"],blend_score:0}));
  let calls=0;
  const result=await contextPage(rows,"query",async()=>{calls++;return [-1,1];},{extended:true,firstOnly:true});
  assert.equal(calls,1);
  assert.equal(result.rows[0],rows[1]);
  assert.equal(result.partial,true);
});

test("a decisive contextual winner can repeat without serving an unscored tail",async t=>{
  const {db,packet,options}=await setup(t,1);
  const {client}=db;
  for (let i=0;i<3;i++) {
    packet.source_key="decisive-"+i;
    packet.messages[0].text="quartz "+i;
    await importTransfer(client,"brain_dev",packet,options);
  }
  const cache=new Map();
  let calls=0,rankings=0;
  const measured={query:async(...args)=>{
    const result=await client.query(...args);
    if (result.rows[0]?.blend_score!=null) rankings++;
    result.rows.forEach((row,i)=>{
      if ("blend_score" in row) row.blend_score=i===0?10:0;
    });
    return result;
  }};
  const run=(limit,offset=0)=>searchArchive(measured,"brain_dev",{
    mode:"blend",contextual:true,query:"quartz",source_id:packet.source_id,limit,offset,
  },{cache,embedQuery:async()=>[1,...Array(767).fill(0)],scorePassages:async()=>{calls++;return [0,0,1];}});
  await client.query("begin isolation level repeatable read read only");
  try {
    const first=await run(1);
    assert.equal(first.next_offset,1);
    assert.equal(calls,0);
    assert.deepEqual(await run(1),first);
    assert.equal(rankings,1);
    assert.equal(calls,0);
    assert.equal(cache.size,1);
    const [winner]=cache.values();
    assert.equal(winner.ids.length,2);
    winner.stamp="stale";
    assert.deepEqual(await run(1),first);
    assert.equal(rankings,2);
    const rest=await run(2,first.next_offset);
    assert.equal(rankings,2);
    assert.equal(calls,1);
    assert.equal(cache.size,1);
    assert.deepEqual((await run(3)).hits,[...first.hits,...rest.hits]);
    assert.equal(rankings,2);
    assert.equal(calls,1);
  } finally {await client.query("rollback");}
});

test("deep ranking uses repeated semantic matches only across a sufficiently indexed window",async()=>{
  const {contextPage}=await import("../scripts/lib/archive-rerank.mjs");
  const run=async n=>{
    const rows=Array.from({length:21},(_,i)=>({
      quote:"reply",id:i,blend_score:1-i/100,fifth:i<n-1?.52:i===18?.8:.4,
    }));
    const result=await contextPage(rows,"query",async(_,texts)=>texts.map(()=>0),{deep:true});
    return result.rows.map(r=>r.id);
  };
  const original=Array.from({length:21},(_,i)=>i);
  assert.deepEqual(await run(9),original);
  const dense=await run(10);
  assert.deepEqual(dense.slice(0,6),[0,1,2,3,4,18]);
  assert.equal(dense[20],20);
  assert.deepEqual(new Set(dense),new Set(original));
});

test("deep search counts only visible matches and ignores repetition with missing keyword vectors",async t=>{
  const {db,packet,options}=await setup(t,5);
  const {client}=db;
  const vector=[1,...Array(767).fill(0)];
  const ids=[];
  for (let i=0;i<12;i++) {
    packet.source_key="support-"+i;
    packet.messages.forEach((m,j)=>m.text="quartz "+i+" "+j);
    const saved=await importTransfer(client,"brain_dev",packet,options);
    ids.push(saved.evidence_ids);
  }
  await client.query("update brain_dev.evidence set embedding=$1::vector where id=any($2::uuid[])",[JSON.stringify(vector),ids.flat()]);
  const run=async(filters={})=>{
    const cache=new Map();
    const search=(limit,store=cache)=>searchArchive(client,"brain_dev",{
      mode:"blend",deep:true,query:"quartz",source_id:packet.source_id,limit,...filters,
    },{cache:store,embedQuery:async()=>vector,scorePassages:async(_,texts)=>texts.map(()=>0)});
    const first=await search(5);
    const [entry]=cache.values();
    const all=await search(12);
    assert.deepEqual(first.hits,all.hits.slice(0,5));
    assert.deepEqual(await search(12),all);
    assert.deepEqual(await search(12,null),all);
    return {hits:all.hits,fifths:entry.candidates.fifths.toSorted()};
  };
  const baseline=await run();
  assert.deepEqual(baseline.fifths,Array(12).fill(1));
  assert.deepEqual((await run({role:"user"})).fifths,Array(12).fill(0.4));
  assert.deepEqual((await run({from:"2026-09-23T00:00:00Z"})).fifths,Array(12).fill(0.4));
  // Keep each closest match identical but weaken the other four in all
  // except the last session, including candidates past the first page.
  const last=baseline.hits.at(-1);
  const weaker=ids.filter(group=>!group.includes(last.id)).flatMap(group=>group.slice(1));
  const set=value=>client.query("update brain_dev.evidence set embedding=$1::vector where id=any($2::uuid[])",[JSON.stringify(value),weaker]);
  await set([0.6,0.8,...Array(766).fill(0)]);
  const dense=await run();
  assert.deepEqual(dense.hits.slice(0,5),baseline.hits.slice(0,5));
  assert.deepEqual(dense.hits[5],last);
  await set(vector);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[0][0]]);
  assert.deepEqual((await run()).fifths,[0.4,...Array(11).fill(1)]);
  await client.query("update brain_dev.evidence set embedding=null where id=$1",[ids[1][1]]);
  assert.deepEqual((await run()).fifths,Array(12).fill(0.4));
});

test("deep blend expands after five and pages through twenty without replacing citations",async t=>{
  const {db,packet,options}=await setup(t,5);
  const {client}=db;
  const saved=new Map();
  for (let i=0;i<23;i++) {
    packet.source_key="deeper-"+i;
    packet.messages.forEach((m,j)=>m.text=["early","before","quartz","after","late"][j]+" "+i);
    const row=await importTransfer(client,"brain_dev",packet,options);
    saved.set(row.evidence_ids[2],row.evidence_ids);
  }
  const cache=new Map(),calls=[];
  let rankings=0,omit=false,forceWinner=false;
  const rereads=[];
  const measured={query:async(...args)=>{
    const result=await client.query(...args);
    if (result.rows[0]?.blend_score!=null) {
      rankings++;
      if (forceWinner) result.rows[3].blend_score=100;
    } else if (forceWinner) rereads.push(result.rows.length);
    if (omit && result.rows.length===21 && !("blend_score" in result.rows[0])) {
      result.rows.pop();
      omit=false;
    }
    return result;
  }};
  const run=(extra={},scorePassages=async(_,texts)=>{
    calls.push(texts);
    return texts.map((_,i)=>texts.length===10 && i===8 ? 1 : 0);
  })=>searchArchive(measured,"brain_dev",{
    query:"quartz",mode:"blend",source_id:packet.source_id,limit:20,deep:true,...extra,
  },{cache,embedQuery:async()=>[1,...Array(767).fill(0)],scorePassages});
  const prior=await run({deep:false,limit:20,contextual:true,rerank:true});
  const blocked=prior.hits[18];
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[saved.get(blocked.id)[3]]);
  await client.query("begin isolation level repeatable read read only");
  try {
    cache.clear();
    calls.length=0;
    const short=await run({limit:5});
    assert.deepEqual(short.hits,prior.hits.slice(0,5));
    assert.equal(calls.length,2);
    const [base]=cache.values();
    assert.equal(base.ids.length,11);
    assert.equal(base.candidates.ids.length,21);
    assert.ok(base.candidates.scores.every(Number.isFinite));
    assert.doesNotMatch(JSON.stringify(base.candidates),/quartz|early|before|after|late/);
    const afterShort=rankings;
    const all=await run();
    assert.equal(rankings,afterShort);
    assert.equal(calls.length,5);
    assert.equal(calls[4][8].split("\n").length,3);
    assert.ok(!calls[4][8].includes("late"));
    assert.deepEqual(all.hits.slice(0,5),short.hits);
    assert.deepEqual(all.hits[5],blocked);
    for (const stale of [true,false]) {
      cache.clear();
      await run({limit:5});
      if (stale) cache.values().next().value.stamp="stale";
      else omit=true;
      const before=rankings;
      assert.deepEqual(await run(),all);
      assert.equal(omit,false);
      assert.equal(rankings,before+1);
    }
    // A fresh cache containing only the deep order also covers its prefix.
    cache.clear();
    assert.deepEqual(await run(),all);
    const deepCalls=calls.length;
    assert.deepEqual(await run({limit:5}),short);
    assert.deepEqual((await run({limit:2,offset:3})).hits,short.hits.slice(3));
    assert.equal(calls.length,deepCalls);
    assert.deepEqual(new Set(all.hits.map(h=>h.id)),new Set(prior.hits.map(h=>h.id)));
    assert.deepEqual((await run({deep:false,contextual:true,rerank:true})).hits,prior.hits);
    const pages=[];
    for (let offset=0;offset!==null;) {
      const page=await run({offset,limit:3});
      pages.push(...page.hits);
      offset=page.next_offset;
    }
    assert.equal(pages.length,23);
    assert.equal(new Set(pages.map(h=>h.id)).size,23);
    assert.deepEqual(pages.slice(0,20),all.hits);
    assert.deepEqual((await run({offset:20,limit:3,deep:false})).hits,pages.slice(20));
    await run({role:"user",limit:5});
    const filtered=rankings;
    calls.length=0;
    await run({role:"user"});
    assert.equal(rankings,filtered);
    assert.equal(calls.length,2);
    assert.ok(calls.flat().every(text=>text.startsWith("quartz") && !text.includes("\n")));
    for(const extra of [{mode:"hybrid"},{contextual:false},{rerank:false}])
      await assert.rejects(run(extra),{code:"invalid"});
    cache.clear();
    let passes=0;
    await assert.rejects(run({},async(_,texts)=>++passes===3?[]:texts.map(()=>0)),{code:"unavailable"});
    assert.equal(cache.size,0);
    await run({limit:5});
    await assert.rejects(run({},async()=>[]),{code:"unavailable"});
    assert.equal(cache.size,1);
    assert.deepEqual(await run(),all);
    // A decisive winner can be anywhere in the original window. Keep
    // database order and the later scores across both expansions.
    forceWinner=true;
    cache.clear();
    const expected=await run();
    cache.clear();
    const first=await run({limit:1});
    const afterFirst=rankings;
    assert.equal(cache.values().next().value.leaderOnly,true);
    assert.deepEqual(first.hits,expected.hits.slice(0,1));
    assert.deepEqual((await run({limit:5})).hits,expected.hits.slice(0,5));
    assert.deepEqual(await run(),expected);
    assert.deepEqual(rereads,[11,21]);
    assert.equal(rankings,afterFirst);
  } finally {await client.query("rollback");}
});

test("brief named questions prefer firsthand evidence and leave ambiguous matches accessible",async()=>{
  const {briefPassages}=await import("../scripts/lib/episode-search.mjs");
  const rows=Array.from({length:11},(_,id)=>({
    id,episode_id:"a",source_locator:"tbrain:session",speaker:"user",message:{speaker:id===1?"Mira Chen":"Jan"},
    quote:id===1?"I picked quartz.":"Quartz was considered.",vocabulary:id===1?3:20,
    passage_score:id===0 ? 1 : id===1 ? .95 : .80,gap:0,
  }));
  const run=(query,input=rows,intent="neutral")=>briefPassages(input,query,intent);
  const page=run("What did MIRA Chen pick?");
  assert.equal(page.rows[0].id,1);
  assert.equal(page.firstPageSize,1);
  assert.equal(page.rows[10].id,10);
  assert.equal(new Set(page.rows).size,11);
  for (const query of ["Did Mira choose?", "Mira Chenier", "Did the user decide?"]) {
    assert.equal(run(query).rows[0].id,0);
  }
  assert.equal(run("Mira Chen",rows,"personal").rows[0].id,0);
  assert.equal(run("Mira Chen",rows.map(r=>({...r,gap:1}))).firstPageSize,null);
  const hidden=rows.map(r=>({...r,speaker:"Mira",message:null}));
  assert.equal(run("Mira",hidden).rows[0].id,0);
  const tied=rows.map(r=>({...r,source_locator:null,speaker:"Mira",quote:"Quartz",vocabulary:2,
    passage_score:[1,.99,.86,.70][r.id]??.60}));
  assert.equal(run("Mira",tied).firstPageSize,2);
  assert.equal(run("What is Mira allergic to?",tied).firstPageSize,2);
  assert.equal(run("Which books did Mira choose?",tied).firstPageSize,3);
  assert.equal(run("Would Mira choose quartz?",tied).firstPageSize,3);
});

test("brief search uses the attributed name on a portable record and preserves continuation",async t=>{
  const {db:{client},packet,options}=await setup(t,4);
  for (const [i,m] of packet.messages.entries()) {
    m.speaker=i===2?"Lin":"Pat";
    m.text=i===2?"I chose quartz.":"Quartz was considered.";
  }
  const {evidence_ids:ids}=await importTransfer(client,"brain_dev",packet,options);
  const vec=y=>[1,y,...Array(766).fill(0)];
  for (const [i,id] of ids.entries()) await client.query(
    "update brain_dev.evidence set embedding=$1 where id=$2",[JSON.stringify(vec([0,1,.25,1.2][i])),id]);
  const cache=new Map();
  const run=(opts={})=>searchArchive(client,"brain_dev",{mode:"passages",brief:true,limit:4,
    query:"What did Lin choose?",source_id:packet.source_id,...opts},{cache,embedQuery:async()=>vec(0)});
  await client.query("begin isolation level repeatable read read only");
  try {
    const ordinary=await run({brief:false});
    assert.equal(ordinary.hits[0].id,ids[0]);
    const page=await run();
    assert.deepEqual(page.hits.map(h=>[h.id,h.speaker,h.text]),[[ids[2],"Lin",packet.messages[2].text]]);
    assert.equal(page.next_offset,1);
    assert.deepEqual(await run(),page);
    const next=await run({offset:page.next_offset});
    assert.equal(next.next_offset,null);
    assert.deepEqual(new Set([...page.hits,...next.hits].map(h=>h.id)),new Set(ids));
    assert.deepEqual(await run({brief:false}),ordinary);
    const filtered=await run({role:"assistant"});
    assert.ok(filtered.hits.length && filtered.hits.every(h=>h.speaker==="Pat"));
  } finally {
    await client.query("rollback");
  }
});

test("reranking brief passages isolates warm rankings and follows offsets without skipping hits",async t=>{
  const {db:{client},packet,options}=await setup(t,14);
  for (const message of packet.messages) message.speaker="Lin";
  const vector=[1,...Array(767).fill(0)];
  const {evidence_ids:ids}=await importTransfer(client,"brain_dev",packet,options);
  await client.query("update brain_dev.evidence set embedding=$1 where id=any($2)",[JSON.stringify(vector),ids]);
  const cache=new Map();
  let calls=0;
  const score=async(_,texts)=>{
    calls++;
    return texts.map((_,i)=>i*3);
  };
  const load=(opts={},saved=cache,scorePassages=score)=>searchArchive(client,"brain_dev",{
    mode:"passages",query:"When did Lin send the synthetic archive message?",source_id:packet.source_id,
    brief:true,rerank:true,limit:10,...opts,
  },{embedQuery:async()=>vector,cache:saved,scorePassages});
  const ranks=p=>p.hits.map(h=>h.id);
  await client.query("begin isolation level repeatable read read only");
  try {
    const plain=await load({rerank:false});
    const first=await load();
    assert.equal(first.next_offset,2);
    assert.equal(calls,1);
    assert.deepEqual(await load({rerank:false}),plain);
    assert.deepEqual(await load(),first);
    const second=await load({offset:2,limit:8});
    assert.equal(calls,1);
    assert.deepEqual(second,await load({offset:2,limit:8},null));
    const last=await load({offset:10});
    assert.deepEqual(new Set([...ranks(first),...ranks(second),...ranks(last)]),new Set(ids));
    assert.deepEqual(ranks(last),ranks(await load({offset:10,rerank:false})));
    assert.equal(calls,2);
    for (const query of ["When did I mention Lin?", "What was the user preference?"]) {
      const fallback=await load({query},null,()=>assert.fail("should skip model"));
      const baseline=await load({query,rerank:false},null);
      assert.deepEqual(fallback.hits,baseline.hits);
      assert.equal(fallback.next_offset,baseline.next_offset);
    }
    await assert.rejects(load({},null,async()=>[NaN]),{code:"unavailable"});
    await assert.rejects(load({brief:false}),{code:"invalid"});
    const filtered=await load({role:"assistant"},null,async(_,texts)=>{
      assert.equal(texts.length,7);
      assert.ok(texts.every(text=>packet.messages.some(m=>m.role==="assistant"&&m.text===text)));
      return texts.map(()=>1);
    });
    assert.ok(filtered.hits.length && filtered.hits.every(h=>h.role==="assistant"));
  } finally {
    await client.query("rollback");
  }
});

test("brief continuation restores deferred citations after a related turn moves up",async t=>{
  const {db:{client},packet,options}=await setup(t,10);
  for (const message of packet.messages) {
    message.speaker="Lin";
    message.role="user";
  }
  // Two messages from one conversation and eight with the same label
  // elsewhere. Only message 3 should share the first result's preference.
  const groups=[[0,3],[1,2,4,5,6,7,8,9]];
  for (const [group,indices] of groups.entries()) {
    await importTransfer(client,"brain_dev",{...packet,source_key:"thread-"+group,
      messages:indices.map(i=>packet.messages[i])},options);
  }
  const vector=[1,...Array(767).fill(0)];
  await client.query("update brain_dev.evidence set embedding=$1",[JSON.stringify(vector)]);
  const cache=new Map();
  let calls=0;
  const scorePassages=async(_,texts)=>{
    calls++;
    return texts.map(text=>[6,5.9,5,4.6,-5,-6,-7,-8,-9,-10][packet.messages.findIndex(m=>m.text===text)]);
  };
  const load=(opts={},saved=cache)=>searchArchive(client,"brain_dev",{
    mode:"passages",query:"What did Lin say about the synthetic archive message?",
    source_id:packet.source_id,brief:true,rerank:true,limit:10,...opts,
  },{embedQuery:async()=>vector,cache:saved,scorePassages});
  await client.query("begin isolation level repeatable read read only");
  try {
    const first=await load();
    assert.equal(first.next_offset,4);
    assert.deepEqual(await load(),first);
    const next=await load({offset:first.next_offset,limit:6});
    assert.equal(calls,1);
    assert.equal(next.next_offset,null);
    assert.deepEqual(next,await load({offset:4,limit:6},null));
    assert.deepEqual([...first.hits,...next.hits].map(h=>h.text),
      [0,1,3,2,4,5,6,7,8,9].map(i=>packet.messages[i].text));
    assert.equal((await load({rerank:false})).hits.length,10);
  } finally {
    await client.query("rollback");
  }
});

test("wide brief reranking moves a later citation across page ten without losing its displaced peer",async t=>{
  const {db:{client},packet,options}=await setup(t,26);
  for (const m of packet.messages) m.speaker="Lin";
  const {evidence_ids:ids}=await importTransfer(client,"brain_dev",packet,options);
  const vector=[1,...Array(767).fill(0)];
  await client.query("update brain_dev.evidence set embedding=$1 where id=any($2)",[JSON.stringify(vector),ids]);
  const cache=new Map();
  const calls=[];
  const input={mode:"passages",query:"What did Lin say about the synthetic archive message?",source_id:packet.source_id};
  const raw=await searchArchive(client,"brain_dev",{...input,limit:20},{embedQuery:async()=>vector});
  const later=raw.hits[19];
  const score=async(_,texts)=>{
    calls.push(texts);
    return texts.map((text,j)=>text===later.text?30:10-2*j);
  };
  const load=(opts={},saved=cache,scorePassages=score)=>searchArchive(client,"brain_dev",
    {...input,brief:true,rerank:true,wide:true,...opts},{embedQuery:async()=>vector,cache:saved,scorePassages});
  await client.query("begin isolation level repeatable read read only");
  try {
    const old=await load({wide:false});
    const first=await load({limit:2});
    assert.deepEqual(first.hits,old.hits);
    assert.equal(first.next_offset,2);
    assert.equal(calls.length,2);
    assert.deepEqual(calls[0],calls[1]);
    // A repeated short page reuses the pair. Only continuation ranks the tail.
    assert.deepEqual((await load()).hits,first.hits);
    assert.equal(calls.length,2);
    const middle=await load({offset:2,limit:8});
    assert.equal(calls.length,4);
    assert.deepEqual(calls[3],raw.hits.slice(10).map(h=>h.text));
    assert.deepEqual(middle.hits[0],later);
    const end=await load({offset:10,limit:10});
    assert.equal(end.next_offset,20);
    assert.equal(calls.length,4);
    const joined=[...first.hits,...middle.hits,...end.hits];
    assert.deepEqual(new Set(joined.map(h=>h.id)),new Set(raw.hits.map(h=>h.id)));
    assert.deepEqual((await load({offset:10,limit:10},null)).hits,end.hits);
    const tail=await load({offset:20});
    assert.deepEqual(tail.hits,(await load({offset:20,wide:false})).hits);
    assert.equal(tail.hits.length,6);
    const overlap=await load({offset:19,limit:4},null);
    assert.deepEqual(overlap.hits,[joined[19],...tail.hits.slice(0,3)]);
    await assert.rejects(load({offset:2},null,async(q,texts)=>texts.includes(later.text)?[]:score(q,texts)),{code:"unavailable"});
    const allowed=new Set(packet.messages.filter(m=>m.role==="assistant").map(m=>m.text));
    const batches=[];
    await load({role:"assistant"},null,async(_,texts)=>{
      batches.push(texts.length);
      assert.ok(texts.every(text=>allowed.has(text)));
      return texts.map(()=>1);
    });
    assert.deepEqual(batches,[10,3]);
  } finally {await client.query("rollback");}
});

test("wide brief search resumes a verified shortlist but rejects a stale or incomplete read",async t=>{
  const {db:{client},packet,options}=await setup(t,26);
  for (const m of packet.messages) m.speaker="Lin";
  const {evidence_ids:ids}=await importTransfer(client,"brain_dev",packet,options);
  const vector=[1,...Array(767).fill(0)];
  await client.query("update brain_dev.evidence set embedding=$1 where id=any($2)",[JSON.stringify(vector),ids]);
  const input={mode:"passages",brief:true,wide:true,rerank:true,query:"What did Lin say about the synthetic archive message?"};
  const cache=new Map(),reads=[],batches=[];
  let truncate=false;
  const db={async query(sql,args){
    const rank=sql.includes("ts_rank_cd");
    reads.push(rank?"rank":args[0].length);
    const result=await client.query(sql,args);
    if (truncate && !rank) result.rows.pop();
    return result;
  }};
  const score=async(_,texts)=>texts.map((_,i)=>i===6?15:10-i);
  const models={embedQuery:async()=>vector,scorePassages:score};
  const read=async(offset,limit)=>{
    const opts={...input,offset,limit};
    const result=await searchArchive(db,"brain_dev",opts,{...models,cache,scorePassages:(q,texts)=>{
      batches.push(texts);
      return score(q,texts);
    }});
    assert.deepEqual(result,await searchArchive(client,"brain_dev",opts,models));
    return result;
  };
  await client.query("begin isolation level repeatable read read only");
  try {
    await read(0,1);
    await read(1,1);
    await read(0,10);
    assert.deepEqual(reads,["rank",2,3]);
    assert.equal(batches.length,1);
    assert.ok(!JSON.stringify([...cache]).includes("synthetic"));
    await read(1,2);
    assert.deepEqual(batches[1],batches[0]);
    assert.equal(batches.length,3);
    await read(2,8);
    await read(0,10);
    assert.deepEqual(reads.slice(3),[21,9,3]);
    assert.equal(batches.length,3);
    cache.clear();
    await read(0,1);
    truncate=true;
    await read(2,10);
    assert.deepEqual(reads.slice(-2),[21,"rank"]);
    truncate=false;
    cache.clear();
    await read(0,2);
    await read(19,5);
    assert.equal(reads.at(-1),"rank");
    cache.clear();
    await read(0,2);
  } finally {await client.query("rollback");}
  await client.query("update brain_dev.sources set label='New label' where id=$1",[packet.source_id]);
  const next=await read(2,8);
  assert.equal(next.hits[0].source.label,"New label");
  assert.deepEqual(reads.slice(-2),[21,"rank"]);
});

test("a short caller limit cannot cap the resumed wide first page",async t=>{
  const {db:{client},packet,options}=await setup(t,14);
  for (const m of packet.messages) m.speaker="Lin";
  const {evidence_ids:ids}=await importTransfer(client,"brain_dev",packet,options);
  const vector=[1,...Array(767).fill(0)];
  await client.query("update brain_dev.evidence set embedding=$1 where id=any($2)",[JSON.stringify(vector),ids]);
  const input={mode:"passages",brief:true,wide:true,rerank:true,query:"Which messages did Lin send?"};
  const cache=new Map(),reads=[];
  let rejectTail=false;
  const db={query(sql,args){
    reads.push(sql.includes("ts_rank_cd")?"rank":args[0].length);
    return client.query(sql,args);
  }};
  const models={embedQuery:async()=>vector,scorePassages:async(_,texts)=>{
    if (texts.length===4 && rejectTail) return [];
    return texts.map((_,j)=>texts.length===4?20-j:1);
  }};
  const load=limit=>searchArchive(db,"brain_dev",{...input,limit},{cache,...models});
  await client.query("begin isolation level repeatable read read only");
  try {
    const short=await load(2);
    rejectTail=true;
    await assert.rejects(load(10),{code:"unavailable"});
    assert.deepEqual(await load(2),short);
    rejectTail=false;
    const full=await load(10);
    assert.deepEqual(full,await searchArchive(client,"brain_dev",{...input,limit:10},models));
    assert.ok(full.hits.length>2);
    assert.deepEqual(full.hits.slice(0,2),short.hits);
    assert.deepEqual(await load(10),full);
    assert.deepEqual(reads,["rank",14,3,14,full.hits.length+1]);
  } finally {await client.query("rollback");}
});

test("wide passage search can recover a short reply outside twenty without repeating a citation",async t=>{
  const {db:{client},packet,options}=await setup(t,23);
  const vector=y=>[1,y,...Array(766).fill(0)];
  const reply="Lin packed quartz.";
  for (const [i,m] of packet.messages.entries()) {
    m.role="other";
    m.speaker="Lin";
    m.text=i===22?reply:"Lin packed quartz with copper brass silver wood timber stone paper clay salt glass "+i;
  }
  const {evidence_ids:ids}=await importTransfer(client,"brain_dev",packet,options);
  for (const [i,id] of ids.entries()) {
    const distance=i<10?0:i===22?0.1:0.25;
    await client.query("update brain_dev.evidence set embedding=$1 where id=$2",[JSON.stringify(vector(distance)),id]);
  }
  const cache=new Map(),batches=[];
  const read=(offset,limit,wide=true)=>searchArchive(client,"brain_dev",{
    mode:"passages",query:"What did Lin pack with quartz?",source_id:packet.source_id,
    brief:true,rerank:true,wide,offset,limit,
  },{cache,embedQuery:async()=>vector(0),scorePassages:async(_,texts)=>{
    batches.push(texts);
    return texts.map(text=>text===reply?12:0);
  }});
  await client.query("begin isolation level repeatable read read only");
  try {
    const ordinary=await read(0,20,false);
    const first=await read(0,20);
    assert.deepEqual(batches[0],batches[1]);
    assert.ok(batches[2].includes(reply));
    assert.deepEqual(first.hits.slice(0,2),ordinary.hits.slice(0,2));
    assert.equal(first.hits[2].text,reply);
    assert.equal(first.next_offset,ordinary.next_offset);
    const joined=first.hits.slice();
    for (let offset=first.next_offset;offset!==null;) {
      const page=await read(offset,4);
      joined.push(...page.hits);
      offset=page.next_offset;
    }
    assert.equal(joined.length,ids.length);
    assert.deepEqual(new Set(joined.map(h=>h.id)),new Set(ids));
    assert.deepEqual((await read(19,4)).hits,joined.slice(19,23));
    assert.deepEqual((await read(20,3)).hits,joined.slice(20));
    assert.ok(!(await read(10,10,false)).hits.some(h=>h.text===reply));
  } finally {await client.query("rollback");}
  // A missing keyword embedding disables the change at every offset.
  await client.query("update brain_dev.evidence set embedding=null where id=$1",[ids[0]]);
  assert.deepEqual((await read(10,13)).hits,(await read(10,13,false)).hits);
  await client.query("update brain_dev.evidence set embedding=$1 where id=$2",[JSON.stringify(vector(0)),ids[0]]);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[22]]);
  batches.length=0;
  await read(2,18);
  assert.ok(batches.length>0 && !batches.flat().includes(reply));
});

test("wide continuations rank the adjacent reply equally on a cold and resumed read",async t=>{
  const {db:{client},packet,options}=await setup(t,13);
  const vector=y=>[1,y,...Array(766).fill(0)];
  for (const [i,m] of packet.messages.entries()) {
    m.role="other";
    m.speaker="Lin";
    m.text="Lin packed quartz "+i+" "+("x".repeat(320));
  }
  const {evidence_ids:ids}=await importTransfer(client,"brain_dev",packet,options);
  for (const [i,id] of ids.entries()) {
    await client.query("update brain_dev.evidence set embedding=$1 where id=$2",
      [JSON.stringify(vector(i===1?0.4:i>3?0.2:0)),id]);
  }
  const cache=new Map(),batches=[];
  const read=(offset,cached)=>searchArchive(client,"brain_dev",{
    mode:"passages",query:"What did Lin pack with quartz?",source_id:packet.source_id,
    brief:true,rerank:true,wide:true,offset,limit:13,
  },{cache:cached?cache:null,embedQuery:async()=>vector(0),scorePassages:async(_,texts)=>{
    batches.push(texts);
    return texts.map(text=>[12,6,9,7][Number(text.split(" ")[3])]??0);
  }});
  await client.query("begin isolation level repeatable read read only");
  try {
    const first=await read(0,true);
    assert.equal(first.next_offset,2);
    assert.equal(batches.length,1);
    const rest=await read(2,true);
    assert.ok(batches[2].includes(packet.messages[1].text));
    assert.equal(rest.hits[0].id,ids[1]);
    assert.deepEqual(await read(2,false),rest);
    assert.deepEqual(new Set([...first.hits,...rest.hits].map(h=>h.id)),new Set(ids));
  } finally {await client.query("rollback");}
});

test("a single named leader resumes at one and preserves the second hit in a warm wide search",async t=>{
  const {db:{client},packet,options}=await setup(t,1);
  const ids=[];
  for (let i=0;i<21;i++) {
    const message={...packet.messages[0],speaker:"Lin",text:"Synthetic archive message "+i};
    const item={...packet,source_key:randomUUID(),messages:[message]};
    ids.push(...(await importTransfer(client,"brain_dev",item,options)).evidence_ids);
  }
  const vector=[1,...Array(767).fill(0)];
  await client.query("update brain_dev.evidence set embedding=$1 where id=any($2)",[JSON.stringify(vector),ids]);
  let calls=0;
  const cache=new Map();
  const read=(offset,limit,saved=cache)=>searchArchive(client,"brain_dev",{
    query:"What did Lin say about the synthetic archive message?",mode:"passages",brief:true,
    wide:true,rerank:true,offset,limit,source_id:packet.source_id,
  },{cache:saved,embedQuery:async()=>vector,scorePassages:async(_,texts)=>{
    calls++;
    return texts.map((_,i)=>i===0?9:-i);
  }});
  await client.query("begin isolation level repeatable read read only");
  try {
    const first=await read(0,10);
    assert.equal(first.next_offset,1);
    assert.deepEqual(await read(0,20),first);
    const second=await read(1,1);
    assert.equal(second.next_offset,2);
    assert.equal(calls,1);
    const rest=await read(1,20);
    assert.equal(calls,3);
    assert.deepEqual(rest.hits[0],second.hits[0]);
    assert.deepEqual(await read(0,10),first);
    assert.deepEqual(await read(1,20,null),rest);
    assert.deepEqual(new Set([...first.hits,...rest.hits].map(h=>h.id)),new Set(ids));
  } finally {await client.query("rollback");}
});

test("exact search finds punctuation beyond the preview, follows citations and never consults models",async t=>{
  const {db,packet,options}=await setup(t,6);
  const query="OR -the %_ C++ 'x'";
  const texts=["\u{1F600}".repeat(2101)+query,query,"or -the %_ c++ 'x'",query,query,"OR -the xy C++ 'x'"];
  packet.messages.forEach((m,i)=>{m.text=texts[i];});
  const {evidence_ids:ids}=await importTransfer(db.client,"brain_dev",packet,options);
  const fail=()=>assert.fail("unexpected local model");
  const deps={cache:new Map(),embedQuery:fail,scorePassages:fail};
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
  for (const mode of ["literal","episodes"]) await search({mode,query:"the"});
});

test("follow an episode ID across keyword modes, filtering before paging and isolating cached hits",async t=>{
  const {db,packet,options}=await setup(t,7);
  const save=async key=>{
    packet.source_key=key;
    packet.messages.forEach((m,i)=>{ m.text=key+" quartz "+i; });
    return importTransfer(db.client,"brain_dev",packet,options);
  };
  const a=await save("alpha"),b=await save("beta");
  const fail=()=>assert.fail("unexpected local inference");
  const cache=new Map();
  const search=input=>searchArchive(db.client,"brain_dev",{query:"quartz",...input},
    {cache,embedQuery:fail,scorePassages:fail});
  for (const mode of ["literal","exact","episodes"]) {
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
  for (const mode of ["literal","exact","episodes"]) {
    const page=await search({mode,episode_id:a.episode_id});
    assert.ok(page.hits.length);
    assert.ok(page.hits.every(hit=>hit.episode_id===a.episode_id && hit.id!==a.evidence_ids[0]));
  }
});
