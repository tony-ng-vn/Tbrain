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
