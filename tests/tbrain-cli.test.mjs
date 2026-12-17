import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { loadEnvLocal } from "./helpers/local-env.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
import { tempDirectory } from "./helpers/temp-directory.mjs";
import { sandbox, offline } from "./helpers/transport.mjs";
import { createOperationJournal } from "../scripts/lib/operation-journal.mjs";
import { searchArchive } from "../scripts/lib/tbrain-store.mjs";

loadEnvLocal();

test("portable CLI validates offline, imports only with consent and reads by source and role", async t => {
  const { cli, portable, env, db } = await sandbox(t);
  const path = join(tempDirectory(t), "day.json");
  const write = input => writeFileSync(path, JSON.stringify(input), { mode: 0o600 });
  const unavailable = { DATABASE_URL: offline, DATABASE_URL_DEV: offline };
  const source_id = cli("add-source", { kind: "test", label: "CLI" }).id;
  env.TBRAIN_ALLOWED_SOURCE_IDS = source_id;
  const packet = fixture({ source_id });
  packet.messages[1].text = "Pottery remains a possibility.";
  const invalid = structuredClone(packet);
  invalid.messages[0].at = "PRIVATE_BAD_DATE";
  write(invalid);
  assert.throws(() => portable(["validate", path], unavailable), error => {
    const result = JSON.parse(error.stderr);
    assert.equal(result.saved, false);
    assert.ok(result.issues.some(issue => issue.path === "messages.0.at"));
    assert.doesNotMatch(error.stderr, /PRIVATE_BAD_DATE/);
    return true;
  });
  write(packet);
  const validated = portable(["validate", path], unavailable);
  assert.equal(validated.state, "prepared");
  assert.equal(validated.saved, false);
  assert.throws(() => portable(["import", path]), e => e.status > 0 && /unauthorized/.test(e.stderr));
  const save = extra => portable(["import", path, "--authorize"], extra);
  assert.throws(() => save({ TBRAIN_ALLOWED_SOURCE_IDS: randomUUID() }), e => e.status > 0 && /unauthorized/.test(e.stderr));
  assert.equal((await db.client.query("select id from brain_dev.archive_records")).rowCount, 0);
  const receipt = save();
  assert.equal(receipt.state, "committed");
  const verified = portable(["verify", receipt.id]);
  assert.equal(verified.state, "verified");
  assert.equal(verified.receipt.id, receipt.id);
  assert.equal(portable(["read", receipt.id]).messages[0].role, "user");
  for (const config of [{}, { TBRAIN_ALLOWED_SOURCE_IDS: ` ${source_id}, ` }]) {
    const replay = save(config);
    assert.equal(replay.id, receipt.id);
    assert.equal(replay.replayed, true);
  }

  cli("set-exclusions", { exclusions: [{ kind: "topic", value: "pottery" }] }, source_id);
  assert.throws(() => save(), e => e.status > 0 && /excluded/.test(e.stderr));
  assert.deepEqual((await db.client.query("select id from brain_dev.archive_records")).rows, [{ id: receipt.id }]);
  cli("set-exclusions", { exclusions: [] }, source_id);

  const query = "pottery";
  assert.throws(()=>portable(["search",query,"--mode","blend","--focus","2"],unavailable),e=>/unavailable/.test(e.stderr));
  for (const args of [["--focus","25"],["--focus","0"],["--focus","1","--context","2"],["--focus","1","--role","user"]])
    assert.throws(()=>portable(["search",query,"--mode","blend",...args],unavailable),e=>/invalid/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","blend","--context","12"],unavailable),e=>/unavailable/.test(e.stderr));
  for(const flags of [["--context","13"],["--context","2","--role","user"]])
    assert.throws(()=>portable(["search",query,"--mode","blend",...flags],unavailable),e=>/invalid/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","blend","--deep"],unavailable),e=>/unavailable/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","hybrid","--deep"],unavailable),e=>/invalid/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","blend","--contextual"],unavailable),e=>/unavailable/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","blend","--contextual","--rerank"],unavailable),e=>/unavailable/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","passages"],unavailable),e=>/unavailable/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","passages","--brief"],unavailable),e=>/unavailable/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","passages","--brief","--rerank"],unavailable),e=>/unavailable/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","passages","--brief","--rerank","--wide"],unavailable),e=>/unavailable/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","passages","--brief","--wide"],unavailable),e=>/invalid/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","hybrid","--brief"],unavailable),e=>/invalid/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","passages","--rerank"],unavailable),e=>/invalid/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","blend","--per-episode","2"],unavailable),e=>/invalid/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","blend","--rerank"],unavailable),e=>/unavailable/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--wide"],unavailable),e=>/invalid/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","hybrid","--wide","--per-episode","2"],unavailable),e=>/invalid/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","hybrid","--wide"],unavailable),e=>/unavailable/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--rerank"],unavailable),e=>/invalid/.test(e.stderr));
  assert.throws(()=>portable(["search",query,"--mode","hybrid","--rerank"],unavailable),e=>/unavailable/.test(e.stderr));
  const search = options => searchArchive(db.client, "brain_dev", { query, ...options });
  const { hits } = await search({ source_id, role: "user" });
  assert.deepEqual(hits.map(hit => hit.role), ["user"]);
  assert.equal(hits[0].source.id, source_id);
  assert.deepEqual(hits[0].read, { tool: "read_evidence", arguments: { id: receipt.evidence_ids[0] } });
  assert.deepEqual((await search({ source_id: randomUUID() })).hits, []);
  assert.equal(portable(["search",query,"--mode","episodes","--per-episode","2"]).hits.length,2);
  assert.throws(()=>portable(["search",query,"--per-episode","2"]),e=>/invalid/.test(e.stderr));
  const page = portable(["search", query, "--source-id", source_id, "--role", "assistant", "--limit", "1"]);
  assert.equal(portable(["search","missing pottery","--mode","episodes"]).hits[0].archive_id,receipt.id);
  assert.deepEqual(page.hits.map(hit => hit.role), ["assistant"]);
  const read = portable(["evidence", page.hits[0].id, "--context", "0", "--text-offset", "3", "--text-limit", "8"]);
  assert.equal(read.evidence.text, packet.messages[1].text.slice(3, 11));
  assert.deepEqual(portable(["search", query, "--offset", "2"]).hits, []);
  packet.messages[0].text = "PRIVATE_CONFLICT";
  write(packet);
  assert.throws(() => save(), e => e.status > 0 && /conflict/.test(e.stderr) && !/PRIVATE_CONFLICT/.test(e.stderr));
  assert.throws(() => portable(["search", query], unavailable), e => e.status > 0 && /unavailable/.test(e.stderr));
});

test("portable import shares one process and records one linked writer trace", async t => {
  const { portable, sql } = await sandbox(t);
  const [{ id: source_id }] = await sql("insert into brain_dev.sources(kind,label) values('test','traced import') returning id");
  const home = tempDirectory(t), directory = join(home, "traces");
  const input = join(home, "PRIVATE_FILE.json"), starts = join(home, "starts");
  const packet = fixture({ source_id, source_key: "PRIVATE_SOURCE_KEY" });
  writeFileSync(input, JSON.stringify(packet));
  const workflow = randomUUID();
  const count = 'import { appendFileSync } from "node:fs"; appendFileSync(process.env.TEST_STARTS, "start\\n")';
  const receipt = portable(["import", input, "--authorize"], {
    TBRAIN_ALLOWED_SOURCE_IDS: source_id, TBRAIN_TRACE: "1", TBRAIN_TRACE_DIR: directory,
    TBRAIN_WORKFLOW_ID: workflow, TEST_STARTS: starts, NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(count),
  });
  const { traces } = await createOperationJournal({ directory }).list({ workflow_id: workflow });
  assert.equal(traces.length, 2);
  const parent = traces.find(row => row.start.operation === "import");
  const writer = traces.find(row => row.start.operation === "import-transfer");
  assert.equal(writer.start.parent_id, parent.id);
  assert.equal(writer.start.entry_point, "brain_cli");
  for (const event of [parent, writer]) {
    assert.equal(event.finish.outcome, "success");
    assert.equal(event.finish.output.references.id, receipt.id);
    assert.equal(event.input.input.content_omitted, true);
  }
  assert.doesNotMatch(JSON.stringify(traces), /PRIVATE_/);
  assert.equal(readFileSync(starts, "utf8"), "start\n");
});
