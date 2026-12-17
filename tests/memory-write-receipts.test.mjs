import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { sandbox } from "./helpers/transport.mjs";
import { completeMemoryNodes } from "../scripts/lib/memory-writes.mjs";
import { makeClient } from "../scripts/brain.mjs";

test("approved CLI writes have durable retry identities across processes", async t => {
  const { cli, sql, db, concurrent } = await sandbox(t);
  const request_id = randomUUID();
  const raw = "  remember this exact thought\nwith its original spacing  ";
  const input = { request_id, type: "note", title: "Synthetic retry", raw, body: raw };
  const add = changes => cli("add-node", { ...input, ...changes });
  const receipt = key => cli("read-write-receipt", undefined, key);
  const first = add();
  const { id } = first;
  assert.equal(first.state, "committed");
  assert.equal(first.request_id, request_id);
  assert.deepEqual(add(), { ...first, replayed: true });
  assert.deepEqual(receipt(request_id), first);
  assert.deepEqual(await sql("select id from brain_dev.nodes where raw=$1", raw), [{ id }]);
  assert.equal(cli("get-node", undefined, id).raw, raw);
  assert.equal(add({ raw: raw + " changed" }).error.code, "conflict");
  assert.equal(cli("get-node", undefined, id).raw, raw);

  await t.test("UUID normalization and invalid deadline rejection", () => {
    const key = randomUUID();
    const saved = add({ request_id: key.toUpperCase() });
    assert.equal(saved.state, "committed");
    assert.equal(saved.request_id, key);
    assert.equal(add({ request_id: key }).id, saved.id);
    const complete = { request_id: randomUUID(), node_ids: [saved.id, saved.id.toUpperCase()], raw: "mark this complete" };
    assert.equal(cli("mark-complete", complete).events.length, 1);
    assert.equal(cli("mark-complete", { ...complete, node_ids: [saved.id] }).replayed, true);
    for (const deadline_at of ["tomorrow", "", "2026-99-99T00:00:00Z"]) {
      const request_id = randomUUID();
      assert.equal(add({ request_id, deadline_at }).error.code, "invalid");
      assert.equal(receipt(request_id).error.code, "not_found");
    }
  });

  await t.test("later edits survive replay and completion keys cannot cross operations", () => {
    const body = "Newly approved readable layer";
    cli("set-readable", { body, title: "A later approved title" }, id);
    cli("set-deadline", { due_at: "2031-05-02T00:00:00Z", raw: "set this deadline", origin: "explicit" }, id);
    assert.deepEqual(add(), { ...first, replayed: true });
    assert.equal(cli("get-node", undefined, id).body, body);
    const completion = { request_id: randomUUID(), node_ids: [id], raw: "mark this complete", occurred_at: "2026-09-24T01:00:00Z" };
    const saved = cli("mark-complete", completion);
    assert.deepEqual(cli("mark-complete", completion), { ...saved, replayed: true });
    assert.equal(cli("mark-complete", { ...completion, request_id }).error.code, "conflict");
  });

  await t.test("failed completion and receipt insertion roll back and can be retried", async () => {
    const missing = randomUUID(), table = "brain_dev.memory_write_receipts";
    const complete = { request_id: randomUUID(), node_ids: [missing], raw: "mark this complete" };
    assert.equal(cli("mark-complete", complete).error.code, "not_found");
    assert.equal(receipt(complete.request_id).error.code, "not_found");
    await sql("insert into brain_dev.nodes(id,type,title,raw) values ($1,'note','late target','raw')", missing);
    const completed = cli("mark-complete", complete);
    assert.equal(completed.state, "committed");
    assert.equal(completed.events.length, 1);
    const packet = { request_id: randomUUID(), title: "Atomic write", raw: "remember to finish this by tomorrow" };
    await sql(`alter table ${table} add constraint reject_synthetic_request check (request_id <> '${packet.request_id}'::uuid)`);
    try {
      assert.equal(cli("add-node", packet).error.code, "unavailable");
      assert.deepEqual(await sql("select id from brain_dev.nodes where title=$1", packet.title), []);
    } finally { await sql(`alter table ${table} drop constraint reject_synthetic_request`); }
    const retry = cli("add-node", packet);
    assert.equal(retry.state, "committed");
    assert.ok(retry.due_at);
    assert.deepEqual(cli("add-node", packet), { ...retry, replayed: true });
    assert.equal((await sql("select id from brain_dev.node_temporal_events where node_id=$1", retry.id)).length, 1);
  });

  await t.test("reinstalled receipt protection rejects mutation and null identities", async () => {
    const migration = await readFile(new URL("../scripts/memory-schema.sql", import.meta.url), "utf8");
    await db.client.query(`begin; set local search_path to brain_dev, public; ${migration} commit;`);
    const table = "brain_dev.memory_write_receipts";
    await assert.rejects(sql(`update ${table} set result='{}' where request_id=$1`, request_id), /append-only/);
    await assert.rejects(sql(`delete from ${table} where request_id=$1`, request_id), /append-only/);
    await assert.rejects(sql(`truncate ${table}`), /append-only/);
    assert.deepEqual(receipt(request_id), first);
    for (const field of ["state", "request_id", "operation"]) {
      const key = randomUUID();
      const result = { state: "committed", request_id: key, operation: "add-node", [field]: null };
      await assert.rejects(sql(`insert into ${table}(request_id,operation,request_digest,result) values ($1,'add-node',$2,$3)`,
        key, "a".repeat(64), result), { code: "23514" });
    }
  });

  const packet = { ...input, request_id: randomUUID(), title: "Concurrent memory" };
  const results = await Promise.all(Array.from({ length: 5 }, () => concurrent("add-node", packet)));
  assert.equal(new Set(results.map(result => result.id)).size, 1);
  assert.equal(results.filter(result => !result.replayed).length, 1);
});

test("five unkeyed completions wait on the same node lock and append one event", async t => {
  const { db, cli, sql, concurrent } = await sandbox(t);
  const { id } = cli("add-node", { title: "Concurrent test", raw: "remember this test" });
  const blocker = makeClient({ connectionString: db.url });
  await blocker.connect();
  try {
    await blocker.query("begin");
    await blocker.query("select id from brain_dev.nodes where id=$1 for update", [id]);
    const jobs = Array.from({ length: 5 }, () => concurrent("mark-complete", { node_ids: [id], raw: "mark this complete" }));
    let blocked = 0;
    try {
      for (let i = 0; i < 100 && blocked < 5; i++) {
        await delay(50);
        blocked = (await sql("select pid from pg_stat_activity where datname=current_database() and wait_event_type='Lock'")).length;
      }
    } finally { await blocker.query("commit"); }
    const results = await Promise.all(jobs);
    assert.equal(blocked, 5);
    assert.equal(results.flatMap(result => result.events).length, 1);
    assert.equal((await sql("select id from brain_dev.node_temporal_events where node_id=$1 and event_type='completed'", id)).length, 1);
  } finally { await blocker.end(); }
});

test("one ordered completion batch keeps exact authorization and a replayable receipt", async t => {
  const { db, sql, cli } = await sandbox(t);
  const ids = (await sql(`insert into brain_dev.nodes(type,title,raw)
    select 'note', 'batch ' || i, 'untouched' from generate_series(1,20) i returning id`))
    .map(row => row.id).sort();
  const prior = ids.pop();
  await completeMemoryNodes(db.client, "brain_dev", { node_ids: [prior], raw: "previously done" });
  let writes = 0;
  const counted = { query(text, args) {
    if (/insert into .*node_temporal_events/i.test(text)) writes++;
    return db.client.query(text, args);
  } };
  const input = { request_id: randomUUID(), raw: "  keep this\nexactly  ", occurred_at: "2027-11-07T01:30:00.123-07:00",
    node_ids: [prior, ...ids.toReversed(), ids[0]] };
  const result = await completeMemoryNodes(counted, "brain_dev", input);
  assert.deepEqual(result.already_completed.map(row => row.id), [prior]);
  assert.deepEqual(result.completed.map(row => row.id), ids);
  assert.deepEqual(result.events.map(row => row.node_id), ids);
  for (const event of result.events) {
    assert.equal(event.raw, input.raw);
    assert.equal(event.occurred_at.toISOString(), "2027-11-07T08:30:00.123Z");
  }
  assert.deepEqual(cli("mark-complete", input), { ...JSON.parse(JSON.stringify(result)), replayed: true });
  assert.equal(writes, 1);
});
