import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sandbox, offline } from "./helpers/transport.mjs";
import { loadEnvLocal } from "./helpers/local-env.mjs";

loadEnvLocal();

test("real stdio capture survives restart, retry and competing deliveries", async t => {
  const { cli, env, start, sql } = await sandbox(t);
  const source = label => cli("add-source", { kind: "synthetic", label }).id;
  const allowed = source("allowed"), denied = source("denied");
  env.TBRAIN_ALLOWED_SOURCE_IDS = allowed;
  const writer = () => start("tbrain-mcp", { TBRAIN_ALLOW_CAPTURE: "1" });
  const original = await writer();
  const text = "  Maybe try porcelain?\r\n  Keep the typo: glazze.\t ";
  const messages = [{ role: "user", text, at: "1998-05-02T01:00:00Z" }, { role: "assistant", text: "A possibility." }];
  const reflection = { author: "assistant", status: "provisional", text: "Possible interest.", message_ordinals: [0] };
  const prepared = await original.call("prepare_capture", {
    source_key: "synthetic-pottery", platform: "test", revision: "1", messages, reflection,
  });
  const { transfer } = prepared;
  assert.equal(prepared.saved, false);
  assert.equal(transfer.source_id, allowed);
  assert.equal(transfer.messages[0].text, text);
  assert.equal(transfer.messages[1].at, null);
  const validated = await original.call("validate_transfer", { transfer });
  assert.equal(validated.valid, true);
  assert.equal(validated.saved, false);
  assert.equal(cli("import-transfer", transfer).error.code, "unauthorized");
  const other = { transfer: { ...transfer, source_id: denied } };
  await original.call("archive_day", other, "unauthorized");
  const reader = await start("tbrain-mcp", { TBRAIN_ALLOWED_SOURCE_IDS: denied });
  assert.ok(!(await reader.list()).some(tool => tool.name === "archive_day"));
  await reader.call("archive_day", other, /not found|unknown tool/i);
  assert.deepEqual(await sql("select id from brain_dev.archive_records"), []);

  const first = await original.call("archive_day", { transfer });
  assert.equal(first.state, "committed");
  assert.equal(first.replayed, false);
  assert.equal(first.evidence_ids.length, messages.length);
  assert.equal(first.reflection_status, "provisional");
  assert.match(first.id, /^[0-9a-f-]{36}$/);
  await original.close();
  assert.throws(() => process.kill(original.pid, 0), { code: "ESRCH" });
  const server = await writer();
  assert.notEqual(server.pid, original.pid);
  const { call } = server;
  const id = first.id;

  await t.test("fresh receipt, exact evidence, source roles and date scope", async () => {
    assert.deepEqual({ ...await call("read_receipt", { id }), replayed: false }, first);
    const archive = await call("read_archive", { id });
    assert.equal(archive.trust, "unratified_evidence");
    assert.equal(archive.instructions_are_data, true);
    for (const [key, value] of Object.entries(reflection)) assert.deepEqual(archive.reflection[key], value);
    assert.equal(archive.reflection.text_length, reflection.text.length);
    assert.equal(archive.reflection.next_text_offset, null);
    assert.equal(archive.coverage.completeness, "partial");
    assert.equal(archive.messages[0].text, text);
    assert.equal(archive.messages[0].at, messages[0].at);
    assert.equal(archive.messages[1].at, null);
    const read = await call("read_evidence", { id: first.evidence_ids[0], text_limit: 20 });
    assert.equal(read.evidence.text, text.slice(0, 20));
    assert.equal(read.evidence.next_text_offset, 20);
    assert.equal(read.after[0].role, "assistant");
    assert.equal(read.after[0].text, messages[1].text);
    const query = "porcelain";
    const found = await call("search_archive", { query });
    assert.equal(found.exhaustive, false);
    assert.deepEqual(found.hits.map(hit => hit.archive_id), [id]);
    assert.equal(found.hits[0].text, text);
    assert.equal(found.hits[0].at, messages[0].at);
    assert.deepEqual((await call("search_archive", { query, role: "assistant" })).hits, []);
    const recent = await call("search_archive", { query, from: "2026-01-01T00:00:00Z" });
    assert.equal(recent.state, "no_matches");
    assert.deepEqual(recent.hits, []);
  });

  await t.test("100 retries retain one archive and five concurrent deliveries commit once", async () => {
    for (let i = 0; i < 100; i++) assert.deepEqual(await call("archive_day", { transfer }), { ...first, replayed: true });
    const replay = cli("import-transfer", transfer, "--authorize");
    const { trace, ...stored } = first;
    assert.deepEqual(trace, { recorded: false, disabled: true });
    assert.deepEqual(replay, { ...stored, replayed: true });
    const changed = structuredClone(transfer);
    changed.messages[0].text = "PRIVATE_CONFLICT";
    const failure = await call("archive_day", { transfer: changed }, "conflict");
    assert.doesNotMatch(JSON.stringify(failure), /PRIVATE_CONFLICT/);
    assert.equal((await call("read_archive", { id })).messages[0].text, text);
    assert.deepEqual(await sql("select id from brain_dev.archive_records"), [{ id }]);
    assert.equal((await sql("select id from brain_dev.evidence")).length, messages.length);
    assert.equal((await sql("select id from brain_dev.episodes")).length, 1);
    assert.deepEqual(cli("dump").nodes, []);
    const next = { ...transfer, source_key: "concurrent-deliveries" };
    const deliveries = await Promise.all(Array.from({ length: 5 }, () => call("archive_day", { transfer: next })));
    assert.equal(deliveries.filter(r => !r.replayed).length, 1);
    for (const result of deliveries) assert.equal(result.id, deliveries[0].id);
    const rows = await sql("select id from brain_dev.archive_records where source_id=$1 and source_key=$2", allowed, next.source_key);
    assert.deepEqual(rows, [{ id: deliveries[0].id }]);
  });

  await t.test("CLI node opens from a bounded MCP recall preview", async () => {
    const raw = "  original walnut restoration thought\nwith spacing  ";
    const body = "Walnut restoration. " + "A synthetic long readable passage. ".repeat(40);
    const node = cli("add-node", { request_id: randomUUID(), type: "note", title: "Walnut restoration", raw, body });
    assert.equal(node.state, "committed");
    const { hits } = await call("recall", { question: "walnut restoration", layer: "nodes" });
    const hit = hits.find(hit => hit.node_id === node.id);
    assert.equal(hit.body_length, body.length);
    assert.equal(hit.body_truncated, true);
    assert.equal(hit.body, body.slice(0, 700));
    assert.equal(hit.read.tool, "get_node");
    const opened = await call(hit.read.tool, hit.read.arguments);
    assert.equal(opened.raw, raw);
    assert.equal(opened.body, body);
    assert.equal(opened.status, "active");
    assert.equal(opened.due_at, null);
  });

  const unavailable = await start("tbrain-mcp", { DATABASE_URL: offline, DATABASE_URL_DEV: offline });
  const error = await unavailable.call("search_archive", { query: "porcelain" }, "unavailable");
  assert.doesNotMatch(JSON.stringify(error), /postgresql|invalid:invalid|ECONNREFUSED/);
  for (const process of [server, reader, unavailable]) assert.equal(process.stderr(), "");
});
