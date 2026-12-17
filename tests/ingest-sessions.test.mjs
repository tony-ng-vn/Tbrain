import test from "node:test";
import assert from "node:assert/strict";
import { loadEnvLocal } from "./helpers/local-env.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { sandbox } from "./helpers/transport.mjs";
import { tempDirectory } from "./helpers/temp-directory.mjs";
import {
  acquireIngestLock, admits, loadConfig,
  processClaudeSessions, processCodexSessions,
  sessionFileIsUnchanged,
} from "../scripts/ingest-sessions.mjs";

loadEnvLocal();

test("session ingestion refuses concurrent processes and recovers stale locks", t => {
  const path = join(tempDirectory(t), "ingest.lock");
  const release = acquireIngestLock(path);
  assert.throws(() => acquireIngestLock(path), /already running/i);
  release();
  writeFileSync(path, "99999999");
  acquireIngestLock(path)();
});

test("only an explicit wildcard opens ingestion and invalid configuration fails closed", t => {
  const saved = process.env.FUZZY_BRAIN_INGEST_CONFIG;
  const path = join(tempDirectory(t), "ingest.json");
  process.env.FUZZY_BRAIN_INGEST_CONFIG = path;
  t.after(() => {
    if (saved === undefined) delete process.env.FUZZY_BRAIN_INGEST_CONFIG;
    else process.env.FUZZY_BRAIN_INGEST_CONFIG = saved;
  });
  function config(allowlist, settledHours = 24) {
    writeFileSync(path, JSON.stringify({ allowlist, settledHours }));
    return loadConfig();
  }
  assert.throws(loadConfig, /no ingest config/);
  const all = config("*").allowlist;
  assert.equal(all, "*");
  for (const slug of ["-Users-tony-Desktop-fuzzy-brain", "-Users-tony-Desktop-some-new-project", ""]) assert.ok(admits(all, slug));
  const selected = config(["fuzzy-brain"]).allowlist;
  assert.ok(admits(selected, "-Users-tony-Desktop-fuzzy-brain"));
  assert.ok(!admits(selected, "-Users-tony-Desktop-work-repo"));
  for (const invalid of [undefined, [], "fuzzy-brain"]) assert.throws(() => config(invalid), /allowlist/);
  for (const invalid of [[""], ["   "], ["fuzzy-brain", 7]]) assert.throws(() => config(invalid), /non-blank string/);
  for (const hours of [-1, "24"]) assert.throws(() => config(selected, hours), /settledHours/);
  assert.equal(config(selected, null).settledHours, 24);
});

const TEST_LABEL = "claude-code-ingest-test";
const CODEX_TEST_LABEL = "codex-ingest-test";
const SESSION_A = "11111111-aaaa-4aaa-8aaa-111111111111"; // allowlisted, has an SSN + real turns
const SESSION_B = "22222222-bbbb-4bbb-8bbb-222222222222"; // not allowlisted
const SESSION_C = "33333333-cccc-4ccc-8ccc-333333333333"; // allowlisted, mentions an excluded person
const CODEX_A = "44444444-dddd-4ddd-8ddd-444444444444"; // codex, fuzzy-brain cwd
const CODEX_B = "55555555-eeee-4eee-8eee-555555555555"; // codex, other cwd
const SESSION_D = "66666666-ffff-4fff-8fff-666666666666"; // allowlisted, one giant turn

function codexSession(id, cwd, text) {
  const message = (role, type, text) => ({ type: "response_item", payload: {
    type: "message", role, content: [{ type, text }],
  } });
  return [
    { type: "session_meta", payload: { id, cwd } },
    message("user", "input_text", text), message("assistant", "output_text", "codex reply"),
  ].map((item, i) => JSON.stringify({ ...item, timestamp: `2026-07-10T09:0${i}:00.000Z` })).join("\n");
}

function makeSession(sessionId, cwd, texts, tool = false) {
  const entry = (type, content) => JSON.stringify({
    type, timestamp: "2026-07-10T09:00:00.000Z", sessionId, cwd, message: { role: type, content },
  });
  const lines = texts.flatMap(text => [
    entry("user", text), entry("assistant", [{ type: "text", text: `reply to: ${text.slice(0, 20)}` }]),
  ]);
  if (tool) lines.push(entry("user", [{ type: "tool_result", tool_use_id: "t1", content: "fixture-tool-output" }]));
  return lines.join("\n");
}

function captureFixture(t, ids, name = "claude") {
  const home = tempDirectory(t);
  const dir = join(home, "claude-code", "allowed");
  mkdirSync(dir, { recursive: true });
  for (const id of ids) {
    const text = name === "claude" ? makeSession(id, "/synthetic/allowed", [id]) : codexSession(id, "/synthetic/allowed", id);
    writeFileSync(join(dir, `${id}.jsonl`), text);
  }
  const capture = name === "claude" ? processClaudeSessions : processCodexSessions;
  return {
    dir,
    run: (deps, overrides) => capture({
      allowlist: "*", archiveRoot: home, liveProjectsDir: join(home, "none"), codexSessionsDir: dir,
      captureProgressDir: join(home, "progress"), ...overrides,
    }, Infinity, {
      loadSessionState: () => ({ source: { id: "synthetic" }, checkpoints: [] }),
      submitChunk() { assert.fail("unexpected batch"); }, ...deps,
    }),
  };
}

test("both sources check existing files without rescanning unrelated checkpoints", async t => {
  for (const name of ["claude", "codex"]) {
    const { dir, run } = captureFixture(t, ["a", "b", "c"], name);
    const { mtimeMs, size } = statSync(join(dir, "a.jsonl"));
    let reads = 0, keys;
    const counts = await run({
      loadSessionState: (_kind, _label, candidates) => {
        keys = candidates;
        return { source: { id: "synthetic" }, checkpoints: [
          { get session_key() { reads++; return "other"; } },
          { session_key: "a", parser_version: 2, file_mtime_ms: mtimeMs, file_size: size },
        ] };
      },
      submitChunk: chunk => chunk.map(() => ({ evidence_count: 1 })),
    });
    assert.deepEqual(keys?.sort(), ["a", "b", "c"]);
    assert.equal(counts.alreadyIngested, 1);
    assert.equal(counts.ingested, 2);
    assert.ok(reads <= 1, `${name} inspected an unrelated checkpoint ${reads} times`);
  }
});

test("large scans still request only candidate checkpoints regardless of the attempt limit", async t => {
  const ids = Array.from({ length: 513 }, (_, i) => "session-" + i);
  const { run } = captureFixture(t, ids);
  const counts = await run({
    loadSessionState(_kind, _label, keys) {
      assert.equal(keys?.length, ids.length);
      assert.deepEqual(new Set(keys), new Set(ids));
      return { source: { id: "synthetic" }, checkpoints: [] };
    },
    submitChunk: chunk => chunk.map(() => ({ evidence_count: 1 })),
  }, { sessionLimit: 1 });
  assert.equal(counts.ingested, 1);
  assert.equal(counts.deferred, ids.length - 1);
});

test("only a current parser checkpoint can skip an unchanged file", () => {
  const checkpoint = { session_key: SESSION_A, parser_version: 2, file_mtime_ms: 1234, file_size: 500 };
  assert.equal(sessionFileIsUnchanged([checkpoint], SESSION_A, 1234, 500), true);
  assert.equal(sessionFileIsUnchanged([checkpoint], SESSION_A, 1235, 500), false);
  assert.equal(sessionFileIsUnchanged([checkpoint], SESSION_A, 1234, 600), false);
  assert.equal(sessionFileIsUnchanged([{ ...checkpoint, parser_version: 1 }], SESSION_A, 1234, 500), false);
  assert.equal(sessionFileIsUnchanged([{ source_locator: SESSION_A, evidence_count: 2, ingested_at: "2026-09-24T00:00:00Z" }], SESSION_A, 1234, 500), false);
});

test("both session archives enforce allowlists, exclusions, redaction and replay", async t => {
  const { cli, sql, env } = await sandbox(t);
  const home = tempDirectory(t);
  const archiveRoot = join(home, "archive"), codexSessionsDir = join(home, "codex"), liveProjectsDir = join(home, "projects");
  mkdirSync(liveProjectsDir);
  const allowed = "/Users/tony/Desktop/fuzzy-brain", denied = "/Users/tony/Desktop/work-repo";
  function claude(id, cwd, texts, tool) {
    const folder = join(archiveRoot, "claude-code", cwd.replaceAll("/", "-"));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, id + ".jsonl"), makeSession(id, cwd, texts, tool));
  }
  claude(SESSION_A, allowed, [
    "remember this thought about the trip <system-reminder>fixture-machine-noise</system-reminder>",
    "my ssn is 123-45-6789 do not keep that", "and one more clean thought",
  ], true);
  claude(SESSION_B, denied, ["work stuff that stays private"]);
  claude(SESSION_C, allowed, ["talked with Jane Doe about something private"]);
  // A single pasted turn larger than the default 1 MB child process buffer.
  const giant = "here is the meeting transcript " + "so many words were said in that room ".repeat(35000);
  claude(SESSION_D, allowed, [giant]);
  const day = join(codexSessionsDir, "2026", "07", "10");
  mkdirSync(day, { recursive: true });
  for (const [id, cwd] of [[CODEX_A, allowed], [CODEX_B, denied]]) {
    writeFileSync(join(day, `rollout-2026-07-10T09-00-00-${id}.jsonl`), codexSession(id, cwd, "help with this project"));
  }

  const config = join(home, "ingest.json");
  writeFileSync(config, JSON.stringify({
    archiveRoot, liveProjectsDir, codexSessionsDir, allowlist: ["fuzzy-brain"], settledHours: 0,
    sourceKind: "claude_code_session", sourceLabel: TEST_LABEL, codexSourceLabel: CODEX_TEST_LABEL,
  }));
  cli("add-source", { kind: "claude_code_session", label: TEST_LABEL, exclusions: [{ kind: "person", value: "Jane Doe" }] });
  const run = () => execFileSync(process.execPath, ["scripts/ingest-sessions.mjs"], {
    encoding: "utf8", timeout: 30000,
    env: { ...env, FUZZY_BRAIN_INGEST_CONFIG: config, FUZZY_BRAIN_INGEST_LOCK: join(home, "ingest.lock") },
  });
  const summary = run();
  for (const word of [/ingested/i, /allowlist/i, /excluded/i]) assert.match(summary, word);
  const inventory = () => sql(`select s.label, split_part(e.source_locator, ':sync:', 1) as session, e.source_locator,
    e.id, length(e.raw) as size, count(v.id)::int as spans from brain_dev.episodes e
    join brain_dev.sources s on s.id=e.source_id left join brain_dev.evidence v on v.episode_id=e.id
    group by s.label,e.id order by session`);
  const before = await inventory();
  assert.deepEqual(before.map(row => [row.session, row.label]), [
    [SESSION_A, TEST_LABEL], [CODEX_A, CODEX_TEST_LABEL], [SESSION_D, TEST_LABEL],
  ]);
  for (const row of before) assert.ok(row.source_locator.startsWith(row.session + ':sync:'));
  assert.ok(before[2].size >= giant.length);
  const turns = id => sql(`select v.quote,v.start_offset,v.end_offset,v.speaker,e.raw
    from brain_dev.evidence v join brain_dev.episodes e on e.id=v.episode_id where e.id=$1 order by v.start_offset`, id);
  const rows = await turns(before[0].id);
  assert.deepEqual(rows.map(row => row.speaker), ["tony", "assistant", "tony", "assistant", "tony", "assistant"]);
  assert.match(rows[0].raw, /\[REDACTED:ssn_pattern\]/);
  assert.match(rows[0].quote, /thought about the trip/);
  for (const { raw, quote, start_offset, end_offset } of rows) {
    assert.doesNotMatch(raw + quote, /123-45-6789|system-reminder|fixture-machine-noise|fixture-tool-output|tool_result/);
    assert.equal(raw.slice(start_offset, end_offset), quote);
  }
  assert.deepEqual((await turns(before[1].id)).map(row => row.speaker), ["tony", "assistant"]);
  run();
  assert.deepEqual(await inventory(), before);
});

test("sessions are submitted in one chunked call; one bad slot fails only itself", async t => {
  const { run } = captureFixture(t, ["first", "second"]);
  t.mock.method(console, "error", () => {});
  const chunks = [];
  const counts = await run({
    submitChunk(chunk) {
      chunks.push(chunk.length);
      return [{ error: "read ETIMEDOUT" }, { evidence_count: 1 }];
    },
  });
  assert.deepEqual(chunks, [2]);
  assert.equal(counts.failed, 1);
  assert.equal(counts.ingested, 1);
  assert.equal(counts.scanned, 2);
});

test("preparation failures consume the capture allowance while intentional exclusions do not", async t => {
  const { run } = captureFixture(t, ["a-excluded", "b-failed", "c-later"]);
  t.mock.method(console, "error", () => {});
  const counts = await run({
    prepare(source, exclusions, id, parsed, context, counts) {
      if (id === "a-excluded") { counts.excluded++; return null; }
      if (id === "b-failed") throw new Error("synthetic preparation error");
      assert.fail("the next session must wait after the failed attempt");
    },
  }, { sessionLimit: 1 });
  assert.equal(counts.excluded, 1);
  assert.equal(counts.failed, 1);
  assert.equal(counts.attempted, 1);
  assert.equal(counts.deferred, 1);
});

test("bounded capture gives later sessions a turn and then retries earlier failures", async t => {
  t.mock.method(console, "error", () => {});
  for (const name of ["claude", "codex"]) {
    await t.test(name, async t => {
      const { run, dir } = captureFixture(t, ["a-failed", "b-later", "c-later"], name);
      const visited = [];
      const capture = () => run({
        prepare(source, exclusions, id) {
          visited.push(id);
          if (id === "a-failed" && name === "claude") throw new Error("synthetic preparation error");
          return { raw: id };
        },
        submitChunk: chunk => chunk.map(item => item.raw === "a-failed"
          ? { error: "conflict" } : { state: "committed", evidence_count: 1 }),
      }, { sessionLimit: 1 });
      for (let i = 0; i < 4; i++) {
        const counts = await capture();
        assert.equal(counts.attempted, 1);
        assert.equal(counts.deferred, 2);
        assert.equal(counts.failed, i % 3 === 0 ? 1 : 0);
      }
      assert.deepEqual(visited, ["a-failed", "b-later", "c-later", "a-failed"]);
      rmSync(join(dir, "a-failed.jsonl"));
      await capture();
      assert.equal(visited.at(-1), "b-later");
    });
  }
});

test("a chunk flushes early once its pending raw bytes cross the size cap, even under the count cap", async t => {
  const { run } = captureFixture(t, ["first", "second", "third"]);
  // Two 2.5 MB episodes cross the byte cap well before the session count limit.
  const raw = "x".repeat(2.5 * 1024 * 1024);
  const chunks = [];
  const counts = await run({
    prepare: () => ({ raw }),
    submitChunk(chunk) {
      chunks.push(chunk.length);
      return chunk.map(() => ({ evidence_count: 0 }));
    },
  });
  assert.deepEqual(chunks, [2, 1]);
  assert.equal(counts.ingested, 3);
  assert.equal(counts.failed, 0);
  assert.equal(counts.scanned, 3);
});

test("small sessions share a bounded writer batch and preserve every result", async t => {
  t.mock.method(console, "error", () => {});
  for (const provider of ["claude", "codex"]) {
    const ids = Array.from({ length: 35 }, (_, i) => "session-" + i);
    const { run } = captureFixture(t, ids, provider);
    const batches = [];
    const counts = await run({
      submitChunk(chunk) {
        batches.push(chunk.map(row => row.source_locator));
        return chunk.map(row => row.source_locator === ids[4]
          ? { error: "conflict" } : { evidence_count: row.evidence.length });
      },
    });
    assert.deepEqual(batches.map(batch => batch.length), [32, 3]);
    assert.deepEqual(batches.flat().sort(), ids.sort());
    assert.equal(counts.ingested, 34);
    assert.equal(counts.evidenceRows, 68);
    assert.equal(counts.failed, 1);
  }
});
