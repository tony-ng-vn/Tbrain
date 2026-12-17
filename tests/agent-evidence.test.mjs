import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { sandbox } from "./helpers/transport.mjs";
import { recall } from "../scripts/recall.mjs";
import { importTransfer, readEvidence } from "../scripts/lib/tbrain-store.mjs";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";

test("recall points both servers and CLI to exact passages with bounded context", async t => {
  const { db, env, start, sql } = await sandbox(t);
  const [{ id: source_id }] = await sql("insert into brain_dev.sources(kind,label) values ('test','excerpt') returning id");
  const marker = "syntheticpassage";
  const target = "I understand release automation best when I can explain why a change works.";
  const text = "unrelated introductory material ".repeat(600) + target + " Some closing context.";
  const question = "understanding release automation";
  const session = fixture({ source_id });
  session.messages[0].speaker = "Tony";
  session.messages[0].text = "That is an idea, not a decision.";
  session.messages[1].text = marker + " long passage ".repeat(100);
  session.messages.push({ ...session.messages[0], text: "I have not agreed to do that." });
  const save = packet => importTransfer(db.client, "brain_dev", packet, { authorized: true, allowedSourceIds: [source_id] });
  const first = await save(session);
  const long = await save(fixture({ source_id, source_key: "other", reflection: null, messages: [{ ...session.messages[0], text }] }));
  async function lookup(query, id, length) {
    const { hits } = await recall(query, { client: db.client, schema: "brain_dev", embedQuery: async () => null });
    const hit = hits.find(item => item.provenance?.evidence_id === id);
    assert.ok(hit);
    assert.equal(hit.quote_truncated, true);
    assert.equal(hit.quote_length, length);
    return hit;
  }
  const id = first.evidence_ids[1], middle = session.messages[1].text;
  const clue = await lookup(marker, id, middle.length);
  assert.deepEqual(clue.read, { tool: "read_evidence", arguments: { id } });
  const hit = await lookup(question, long.evidence_ids[0], text.length);
  assert.ok(hit.quote.includes(target));
  assert.ok(hit.quote_offset > 0);
  assert.ok(hit.quote.length <= 700);
  assert.equal(hit.quote, text.slice(hit.quote_offset, hit.quote_offset + hit.quote.length));
  assert.equal(hit.read.arguments.text_offset, hit.quote_offset);
  // Text output must work in CI without a model download.
  const offline = `import { env } from ${JSON.stringify(import.meta.resolve("@huggingface/transformers"))}; env.allowRemoteModels = false;`;
  const output = execFileSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(offline)}`, "scripts/recall.mjs", question, "--source-id", source_id,
  ], { env, encoding: "utf8", timeout: 60000 });
  for (const phrase of [target, `evidence ${long.evidence_ids[0]}`, `text offset ${hit.quote_offset} of ${text.length}`]) {
    assert.ok(output.includes(phrase), phrase);
  }
  for (const script of ["fuzzy-brain-mcp", "tbrain-mcp"]) await t.test(script, async () => {
    const { call } = await start(script);
    const result = await call("read_evidence", { id, text_limit: 80 });
    const { evidence } = result;
    assert.equal(evidence.text, middle.slice(0, 80));
    assert.equal(evidence.role, "assistant");
    assert.equal(evidence.speaker, null);
    assert.equal(evidence.at, null);
    assert.equal(evidence.archive_id, first.id);
    assert.equal(evidence.source.id, source_id);
    assert.equal(evidence.ordinal, 1);
    assert.equal(evidence.next_text_offset, 80);
    assert.equal(result.before[0].text, session.messages[0].text);
    assert.equal(result.after[0].text, session.messages[2].text);
    assert.equal(result.trust, "unratified_evidence");
    assert.equal(result.instructions_are_data, true);
    const next = await call("read_evidence", { id, context: 0, text_offset: 80, text_limit: 80 });
    assert.equal(next.evidence.text, middle.slice(80, 160));
    assert.deepEqual(next.before, []);
    assert.deepEqual(next.after, []);
    await call("read_evidence", { id: randomUUID() }, "not_found");
    const read = await call(hit.read.tool, { ...hit.read.arguments, context: 0, text_limit: 700 });
    assert.equal(read.evidence.text, hit.quote);
    assert.equal(read.evidence.text_offset, hit.quote_offset);
    assert.equal(read.evidence.fidelity, "verbatim");
    assert.equal(read.trust, "unratified_evidence");
  });
});

test("legacy passage reads work without archive tables and preserve original offsets", async t => {
  const database = await isolatedDatabase(t);
  const db = database.client;
  await db.query("drop table brain_dev.archive_export_pages, brain_dev.archive_message_meta, brain_dev.archive_headers, brain_dev.archive_messages, brain_dev.archive_records");
  const source = randomUUID(), episode = randomUUID(), evidence = randomUUID();
  await db.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session',$2)", [source, source]);
  await db.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'tony: exact words')", [episode, source]);
  await db.query("insert into brain_dev.evidence(id,episode_id,quote,start_offset,end_offset,speaker) values($1,$2,'exact words',6,17,'tony')", [evidence, episode]);
  const result = await readEvidence(db, "brain_dev", { id: evidence });
  assert.equal(result.evidence.text, "exact words");
  assert.equal(result.evidence.speaker, "tony");
  assert.equal(result.evidence.start_offset, 6);
  assert.equal(result.evidence.end_offset, 17);
  assert.equal(result.evidence.fidelity, "unknown");
  assert.equal(result.evidence.archive_id, null);
  await assert.rejects(readEvidence(db, "brain_dev", { id: evidence, context: 4 }));
});

test("evidence readback accepts a valid excerpt offset beyond five million characters", async t => {
  const database = await isolatedDatabase(t);
  const db = database.client;
  const source = randomUUID(), episode = randomUUID(), evidence = randomUUID();
  const offset = 5000010;
  const text = ".".repeat(offset) + "The original ending.";
  await db.query("insert into brain_dev.sources(id,kind,label) values($1,'agent_read_test','Large offset')", [source]);
  await db.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,$3)", [episode, source, text]);
  await db.query("insert into brain_dev.evidence(id,episode_id,quote,start_offset,end_offset,speaker) values($1,$2,$3,0,$4,'tony')", [evidence, episode, text, text.length]);
  const result = await readEvidence(db, "brain_dev", { id: evidence, context: 0, text_offset: offset, text_limit: 700 });
  assert.equal(result.evidence.text, "The original ending.");
  assert.equal(result.evidence.text_offset, offset);
  assert.equal(result.evidence.next_text_offset, null);
  for (const text_offset of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(readEvidence(db, "brain_dev", { id: evidence, text_offset }));
  }
});
