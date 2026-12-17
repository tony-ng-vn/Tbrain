import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { makeClient } from "../scripts/brain.mjs";
import { loadEnvLocal } from "./helpers/local-env.mjs";
import { createTbrainTestDatabase } from "./helpers/tbrain-database.mjs";
import { sandbox } from "./helpers/transport.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
import { importTransfer, readReceipt, readArchive, readSource, searchArchive } from "../scripts/lib/tbrain-store.mjs";

loadEnvLocal();

test("archive test setup rejects remote and redirected database URLs before connecting", async () => {
  await assert.rejects(createTbrainTestDatabase("postgresql://user@remote.example/brain"), /loopback/);
  await assert.rejects(createTbrainTestDatabase("postgresql://user@127.0.0.1/brain?host=remote.example"), /unsupported connection parameter/);
});

test("portable archive transactions in a disposable database", async t => {
  const { db, sql } = await sandbox(t);
  const client = db.client, schema = "brain_dev";
  const [{ id: source_id }] = await sql("insert into brain_dev.sources(kind,label) values ('test','archive') returning id");
  let serial = 0;
  const packet = () => fixture({ source_id, source_key: `synthetic-day-${++serial}` });
  const save = p => importTransfer(client, schema, p, { authorized: true, allowedSourceIds: [source_id] });
  const read = (id, options) => readArchive(client, schema, { id, ...options });
  const records = p => sql("select id from brain_dev.archive_records where source_key=$1", p.source_key);
  await assert.rejects(importTransfer(client, schema, packet()), { code: "unauthorized" });
  await assert.rejects(importTransfer(client, schema, packet(), { authorized: true, allowedSourceIds: [] }), { code: "unauthorized" });
  assert.deepEqual(await sql("select id from brain_dev.archive_records"), []);
  const first = packet(), receipt = await save(first), id = receipt.id;
  assert.equal(receipt.state, "committed");
  assert.deepEqual(await sql("select id from brain_dev.nodes union all select id from brain_dev.edges"), []);
  const view = await read(id);
  assert.equal(view.messages[0].text, first.messages[0].text);
  assert.equal(view.messages[0].at, null);
  assert.equal(view.reflection.author, "assistant");
  assert.equal(view.reflection.status, "provisional");
  const page = await read(id, { offset: 1, limit: 1 });
  assert.deepEqual(page.messages.map(m => m.role), ["assistant"]);
  assert.equal(page.total_messages, 2);

  await t.test("durable receipts, replay, conflict and append-only source layers", async () => {
    assert.deepEqual(await save(first), { ...receipt, replayed: true });
    const changed = structuredClone(first);
    changed.messages[0].text = "Conflicting source text.";
    await assert.rejects(save(changed), { code: "conflict" });
    assert.deepEqual(await records(first), [{ id }]);
    assert.equal((await read(id)).messages[0].text, first.messages[0].text);
    const fresh = makeClient({ connectionString: db.url });
    await fresh.connect();
    try { assert.equal((await readReceipt(fresh, schema, id)).digest, receipt.digest); }
    finally { await fresh.end(); }
    await assert.rejects(readReceipt(client, schema, randomUUID()), { code: "not_found" });
    for (const [table, field, key] of [
      ["archive_records", "revision", id], ["episodes", "raw", receipt.episode_id], ["evidence", "quote", receipt.evidence_ids[0]],
    ]) await assert.rejects(sql(`update brain_dev.${table} set ${field}='changed' where id=$1`, key), /append-only/);
  });

  await t.test("unembedded older sources keep independent dates and observation groups", async () => {
    const dates = ["1998-05-02T01:00:00Z", "2020-02-01T10:00:00Z", "2026-08-01T10:00:00Z"];
    const expected = [];
    for (const at of dates) {
      const p = packet();
      Object.assign(p.messages[0], { text: "I discussed astrolabe pottery.", at });
      await save(p);
      expected.push([at, `${source_id}:${p.source_key}`]);
    }
    const found = await searchArchive(client, schema, { query: "astrolabe" });
    assert.equal(found.exhaustive, false);
    assert.deepEqual(found.hits.map(h => [h.at, h.observation_group]).sort(), expected);
    const future = await searchArchive(client, schema, { query: "astrolabe", from: "2027-01-01T00:00:00Z" });
    assert.deepEqual(future.hits, []);
    assert.equal(future.state, "no_matches");
  });

  await t.test("evidence failure rolls back the preceding episode insert and permits retry", async () => {
    const p = packet();
    p.messages[0].text = "synthetic_storage_failure";
    await sql("alter table brain_dev.evidence add constraint synthetic_failure check (quote <> 'synthetic_storage_failure')");
    try {
      await assert.rejects(save(p), { code: "23514", constraint: "synthetic_failure" });
      assert.deepEqual(await records(p), []);
      assert.deepEqual(await sql("select id from brain_dev.episodes where raw like 'synthetic_storage_failure%'"), []);
    } finally { await sql("alter table brain_dev.evidence drop constraint synthetic_failure"); }
    assert.equal((await save(p)).state, "committed");
  });

  await t.test("corrections need lineage and preserve the earlier source", async () => {
    const corrected = structuredClone(first);
    corrected.messages[0].text = "Correction: I meant sculpture.";
    const relation = { receipt_id: id, kind: "correction", note: "User corrected the activity." };
    const next = await save({ ...corrected, revision: "2", relation });
    const old = await read(id);
    assert.equal(old.messages[0].text, first.messages[0].text);
    assert.ok(old.related.some(x => x.id === next.id));
    await assert.rejects(save({ ...first, revision: "3" }), { code: "conflict" });
    const p = packet();
    p.relation = { receipt_id: randomUUID(), kind: "supplements", note: "Unavailable parent" };
    await assert.rejects(save(p), { code: "not_found" });
    assert.deepEqual(await records(p), []);
  });

  await t.test("exports preserve original bytes and long messages expose continuation offsets", async () => {
    const p = packet(), text = "line 1\r\nline 2\n";
    p.coverage.kind = "source_export";
    p.original = { media_type: "text/plain", text };
    const source = await readSource(client, schema, { id: (await save(p)).id, offset: 6, limit: 4 });
    assert.equal(source.text, text.slice(6, 10));
    assert.equal(source.origin, "provided_source_export");
    const long = packet();
    long.messages[0].text = "a".repeat(16000);
    const [message] = (await read((await save(long)).id, { limit: 1, text_limit: 1000 })).messages;
    assert.equal(message.text, "a".repeat(1000));
    assert.equal(message.next_text_offset, 1000);
  });

  await t.test("redacted replay preserves identity and exclusions cover reflections and decoded text", async () => {
    const p = packet();
    p.messages[0].text = "SSN 123-45-6789";
    const saved = await save(p);
    const [{ bundle }] = await sql("select bundle from brain_dev.archive_records where id=$1", saved.id);
    assert.doesNotMatch(JSON.stringify(bundle), /123-45-6789/);
    assert.equal((await save(bundle)).id, saved.id);
    p.messages[0].text = "SSN 234-56-7890";
    await assert.rejects(save(p), { code: "conflict" });
    for (const [field, value] of [["reflection", "classified"], ["message", 'private "quoted"\nmaterial']]) {
      await sql("update brain_dev.sources set exclusions=$2 where id=$1", source_id, JSON.stringify([{ kind: "topic", value }]));
      const excluded = packet();
      (field === "message" ? excluded.messages[0] : excluded.reflection).text = value;
      await assert.rejects(save(excluded), { code: "excluded" });
      assert.deepEqual(await records(excluded), []);
    }
  });
});

test("revision pages continue across CLI and MCP independently of message offsets", async t => {
  const { db, sql, portable, start } = await sandbox(t);
  const [{ id: source_id }] = await sql("insert into brain_dev.sources(kind,label) values ('test','history') returning id");
  const ids = [];
  for (let i = 0; i < 103; i++) {
    const relation = i ? { receipt_id: ids.at(-1), kind: "correction", note: "Later version" } : null;
    const packet = fixture({ source_id, revision: String(i), relation });
    const saved = await importTransfer(db.client, "brain_dev", packet, { authorized: true, allowedSourceIds: [source_id] });
    ids.push(saved.id);
  }
  const { call } = await start("tbrain-mcp");
  const id = ids[0];
  const first = await call("read_archive", { id, limit: 1 });
  assert.equal(first.next_offset, 1);
  assert.equal(first.next_related_offset, 100);
  assert.equal(first.related_may_be_truncated, true);
  const args = { id, offset: first.next_offset, limit: 1, related_offset: first.next_related_offset };
  const second = portable(["read", id, "1", "1", "--related-offset", String(first.next_related_offset)]);
  assert.equal(second.next_related_offset, null);
  assert.equal(second.related_may_be_truncated, false);
  assert.equal(second.messages[0].ordinal, 1);
  assert.deepEqual([...first.related, ...second.related].map(row => row.id), ids);
  assert.deepEqual((await call("read_archive", args)).related, second.related);
  await call("read_archive", { id, related_offset: -1 }, true);
});
