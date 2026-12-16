// Session ingestion tests use synthetic files and a disposable brain_dev database.
// Exercises the whole Phase 2 pipeline: archive fixture -> parser ->
// allowlist -> DB exclusions -> CLI verbs -> episodes + evidence.
import test from "node:test";
import assert from "node:assert/strict";
import { loadEnvLocal } from "./helpers/local-env.mjs";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createTbrainTestDatabase } from "./helpers/tbrain-database.mjs";
import {
  acquireIngestLock, admits, loadConfig,
  processClaudeSessions, processCodexSessions,
  sessionFileIsUnchanged,
} from "../scripts/ingest-sessions.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
loadEnvLocal();

test("session ingestion refuses a concurrent process and recovers a stale lock", () => {
  const dir = mkdtempSync(join(tmpdir(), "fuzzy-brain-ingest-lock-test-"));
  const lockPath = join(dir, "ingest.lock");
  try {
    const release = acquireIngestLock(lockPath);
    assert.throws(() => acquireIngestLock(lockPath), /already running/i);
    release();

    writeFileSync(lockPath, "99999999");
    const releaseRecovered = acquireIngestLock(lockPath);
    releaseRecovered();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfig and admits: wildcard opens, everything else stays fail-closed", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "fuzzy-ingest-config-"));
  const configPath = join(home, "ingest.json");
  const savedEnv = process.env.FUZZY_BRAIN_INGEST_CONFIG;
  process.env.FUZZY_BRAIN_INGEST_CONFIG = configPath;

  try {
    await t.test("the explicit wildcard admits any project slug or cwd", () => {
      writeFileSync(configPath, JSON.stringify({ allowlist: "*", settledHours: 24 }));
      const cfg = loadConfig();
      assert.equal(cfg.allowlist, "*");
      assert.ok(admits(cfg.allowlist, "-Users-tony-Desktop-fuzzy-brain"));
      assert.ok(admits(cfg.allowlist, "-Users-tony-Desktop-some-new-project"));
      assert.ok(admits(cfg.allowlist, ""));
    });

    await t.test("an array allowlist still admits by substring and refuses the rest", () => {
      writeFileSync(configPath, JSON.stringify({ allowlist: ["fuzzy-brain"] }));
      const cfg = loadConfig();
      assert.ok(admits(cfg.allowlist, "-Users-tony-Desktop-fuzzy-brain"));
      assert.ok(!admits(cfg.allowlist, "-Users-tony-Desktop-work-repo"));
    });

    await t.test("missing config still refuses", () => {
      process.env.FUZZY_BRAIN_INGEST_CONFIG = join(home, "does-not-exist.json");
      assert.throws(loadConfig, /no ingest config/);
      process.env.FUZZY_BRAIN_INGEST_CONFIG = configPath;
    });

    await t.test("missing allowlist still refuses", () => {
      writeFileSync(configPath, JSON.stringify({ settledHours: 24 }));
      assert.throws(loadConfig, /allowlist/);
    });

    await t.test("an empty array allowlist still refuses", () => {
      writeFileSync(configPath, JSON.stringify({ allowlist: [] }));
      assert.throws(loadConfig, /allowlist/);
    });

    await t.test("only the exact string '*' is a wildcard; other strings refuse", () => {
      writeFileSync(configPath, JSON.stringify({ allowlist: "fuzzy-brain" }));
      assert.throws(loadConfig, /allowlist/);
    });

    await t.test("blank and non-string allowlist entries refuse instead of matching everything", () => {
      for (const allowlist of [[""], ["   "], ["fuzzy-brain", 7]]) {
        writeFileSync(configPath, JSON.stringify({ allowlist }));
        assert.throws(loadConfig, /non-blank string/);
      }
    });

    await t.test("settledHours must be finite and non-negative", () => {
      for (const settledHours of [-1, "24", null]) {
        writeFileSync(configPath, JSON.stringify({ allowlist: ["fuzzy-brain"], settledHours }));
        if (settledHours === null) {
          assert.equal(loadConfig().settledHours, 24);
        } else {
          assert.throws(loadConfig, /settledHours/);
        }
      }
    });
  } finally {
    if (savedEnv === undefined) delete process.env.FUZZY_BRAIN_INGEST_CONFIG;
    else process.env.FUZZY_BRAIN_INGEST_CONFIG = savedEnv;
    rmSync(home, { recursive: true, force: true });
  }
});

const TEST_LABEL = "claude-code-ingest-test";
const CODEX_TEST_LABEL = "codex-ingest-test";
const SESSION_A = "11111111-aaaa-4aaa-8aaa-111111111111"; // allowlisted, has an SSN + real turns
const SESSION_B = "22222222-bbbb-4bbb-8bbb-222222222222"; // not allowlisted
const SESSION_C = "33333333-cccc-4ccc-8ccc-333333333333"; // allowlisted, mentions an excluded person
const CODEX_A = "44444444-dddd-4ddd-8ddd-444444444444"; // codex, fuzzy-brain cwd
const CODEX_B = "55555555-eeee-4eee-8eee-555555555555"; // codex, other cwd
const SESSION_D = "66666666-ffff-4fff-8fff-666666666666"; // allowlisted, one giant turn

function codexSession(sessionId, cwd, userText) {
  return [
    JSON.stringify({
      type: "session_meta",
      timestamp: "2026-07-10T09:00:00.000Z",
      payload: { id: sessionId, cwd },
    }),
    JSON.stringify({
      type: "response_item",
      timestamp: "2026-07-10T09:01:00.000Z",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text: userText }] },
    }),
    JSON.stringify({
      type: "response_item",
      timestamp: "2026-07-10T09:02:00.000Z",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "codex reply" }] },
    }),
  ].join("\n");
}

function entry(type, content, extra = {}) {
  return JSON.stringify({
    type,
    timestamp: extra.ts ?? "2026-07-10T09:00:00.000Z",
    sessionId: extra.sessionId,
    cwd: extra.cwd,
    message: { role: type, content },
    ...extra.flags,
  });
}

function makeSession(sessionId, cwd, userTexts) {
  const lines = [];
  for (const t of userTexts) {
    lines.push(entry("user", t, { sessionId, cwd }));
    lines.push(entry("assistant", [{ type: "text", text: `reply to: ${t.slice(0, 20)}` }], { sessionId, cwd }));
  }
  return lines.join("\n");
}

function captureFixture(t, ids, name = "claude") {
  const home = mkdtempSync(join(tmpdir(), "capture-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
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
    let reads = 0;
    const counts = await run({
      loadSessionState: () => ({ source: { id: "synthetic" }, checkpoints: [
        { get session_key() { reads++; return "other"; } },
        { session_key: "a", parser_version: 2, file_mtime_ms: mtimeMs, file_size: size },
      ] }),
      submitChunk: chunk => chunk.map(() => ({ evidence_count: 1 })),
    });
    assert.equal(counts.alreadyIngested, 1);
    assert.equal(counts.ingested, 2);
    assert.ok(reads <= 1, `${name} inspected an unrelated checkpoint ${reads} times`);
  }
});

test("only a current parser checkpoint can skip an unchanged file", () => {
  const checkpoint = { session_key: SESSION_A, parser_version: 2, file_mtime_ms: 1234, file_size: 500 };
  assert.equal(sessionFileIsUnchanged([checkpoint], SESSION_A, 1234, 500), true);
  assert.equal(sessionFileIsUnchanged([checkpoint], SESSION_A, 1235, 500), false);
  assert.equal(sessionFileIsUnchanged([checkpoint], SESSION_A, 1234, 600), false);
  assert.equal(sessionFileIsUnchanged([{ ...checkpoint, parser_version: 1 }], SESSION_A, 1234, 500), false);
  assert.equal(sessionFileIsUnchanged([{ source_locator: SESSION_A, evidence_count: 2, ingested_at: "2026-09-24T00:00:00Z" }], SESSION_A, 1234, 500), false);
});

test("ingest-sessions: archive fixtures flow into brain_dev with every guard enforced", async (t) => {
  const database = await createTbrainTestDatabase();
  t.after(() => database.close());
  const client = database.client;

  const home = mkdtempSync(join(tmpdir(), "fuzzy-ingest-"));
  const archive = join(home, "session-archive", "claude-code");
  const projectsDir = join(home, "fake-projects"); // stands in for ~/.claude/projects

  const allowedSlug = "-Users-tony-Desktop-fuzzy-brain";
  const otherSlug = "-Users-tony-Desktop-work-repo";
  mkdirSync(join(archive, allowedSlug), { recursive: true });
  mkdirSync(join(archive, otherSlug), { recursive: true });
  mkdirSync(projectsDir, { recursive: true });

  writeFileSync(
    join(archive, allowedSlug, `${SESSION_A}.jsonl`),
    makeSession(SESSION_A, "/Users/tony/Desktop/fuzzy-brain", [
      "i want to remember this thought about the trip",
      "my ssn is 123-45-6789 do not keep that",
      "and one more clean thought",
    ]),
  );
  writeFileSync(
    join(archive, otherSlug, `${SESSION_B}.jsonl`),
    makeSession(SESSION_B, "/Users/tony/Desktop/work-repo", ["work stuff that stays out of the cloud"]),
  );
  writeFileSync(
    join(archive, allowedSlug, `${SESSION_C}.jsonl`),
    makeSession(SESSION_C, "/Users/tony/Desktop/fuzzy-brain", ["talked with Jane Doe about something private"]),
  );
  // A pasted-transcript-sized turn: the episode raw echoed back by
  // add-episode exceeds execFileSync's default 1MB maxBuffer (the exact
  // crash the first wildcard backfill hit on a real Granola paste).
  writeFileSync(
    join(archive, allowedSlug, `${SESSION_D}.jsonl`),
    makeSession(SESSION_D, "/Users/tony/Desktop/fuzzy-brain", [
      "here is the whole meeting transcript " + "so many words were said in that room ".repeat(35000),
    ]),
  );

  const codexDir = join(home, "codex-sessions", "2026", "07", "10");
  mkdirSync(codexDir, { recursive: true });
  writeFileSync(
    join(codexDir, `rollout-2026-07-10T09-00-00-${CODEX_A}.jsonl`),
    codexSession(CODEX_A, "/Users/tony/Desktop/fuzzy-brain", "codex, help with the brain repo"),
  );
  writeFileSync(
    join(codexDir, `rollout-2026-07-10T09-30-00-${CODEX_B}.jsonl`),
    codexSession(CODEX_B, "/Users/tony/Desktop/work-repo", "codex, help with work stuff"),
  );

  const configPath = join(home, "ingest.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      allowlist: ["fuzzy-brain"],
      settledHours: 0,
      sourceKind: "claude_code_session",
      sourceLabel: TEST_LABEL,
      codexSourceLabel: CODEX_TEST_LABEL,
      archiveRoot: join(home, "session-archive"),
      liveProjectsDir: projectsDir,
      codexSessionsDir: join(home, "codex-sessions"),
    }),
  );

  const env = {
    ...process.env,
    DATABASE_URL: database.url,
    DATABASE_URL_DEV: database.url,
    BRAIN_SCHEMA: "brain_dev",
    FUZZY_BRAIN_INGEST_CONFIG: configPath,
    FUZZY_BRAIN_INGEST_LOCK: join(home, "ingest.lock"),
  };

  const run = () =>
    execFileSync("node", [join(root, "scripts", "ingest-sessions.mjs")], { env, encoding: "utf8" });

  try {
    // Pre-seed the source with the person exclusion so enforcement is real.
    execFileSync("node", [join(root, "scripts", "brain.mjs"), "add-source"], {
      env,
      encoding: "utf8",
      input: JSON.stringify({
        kind: "claude_code_session",
        label: TEST_LABEL,
        exclusions: [{ kind: "person", value: "Jane Doe" }],
      }),
    });

    const firstRun = run();

    await t.test("allowlisted session ingested; non-allowlisted stayed out", async () => {
      const { rows } = await client.query(
        `select e.source_locator from brain_dev.episodes e
         join brain_dev.sources s on s.id = e.source_id
         where s.label = $1`,
        [TEST_LABEL],
      );
      const locators = rows.map((r) => r.source_locator);
      assert.ok(locators.some(locator => locator.startsWith(`${SESSION_A}:sync:`)), "allowlisted session must be ingested");
      assert.ok(!locators.some(locator => locator.startsWith(SESSION_B)), "non-allowlisted session must never reach the cloud DB");
    });

    await t.test("excluded-person session produced zero rows", async () => {
      const { rows } = await client.query(
        `select count(*)::int as n from brain_dev.episodes e
         join brain_dev.sources s on s.id = e.source_id
         where s.label = $1 and split_part(e.source_locator, ':sync:', 1) = $2`,
        [TEST_LABEL, SESSION_C],
      );
      assert.equal(rows[0].n, 0);
    });

    await t.test("turns became evidence spans with speakers and exact offsets", async () => {
      const { rows } = await client.query(
        `select v.quote, v.start_offset, v.end_offset, v.speaker, e.raw
         from brain_dev.evidence v
         join brain_dev.episodes e on e.id = v.episode_id
         join brain_dev.sources s on s.id = e.source_id
         where s.label = $1 and split_part(e.source_locator, ':sync:', 1) = $2
         order by v.start_offset`,
        [TEST_LABEL, SESSION_A],
      );
      assert.equal(rows.length, 6); // 3 user + 3 assistant turns
      assert.equal(rows[0].speaker, "tony");
      assert.equal(rows[1].speaker, "assistant");
      for (const r of rows) {
        assert.equal(r.raw.slice(r.start_offset, r.end_offset), r.quote, "offsets must bound the quote exactly");
      }
    });

    await t.test("a giant-turn session still ingests whole (no cli buffer crash)", async () => {
      const { rows } = await client.query(
        `select count(*)::int as n from brain_dev.episodes e
         join brain_dev.sources s on s.id = e.source_id
         where s.label = $1 and split_part(e.source_locator, ':sync:', 1) = $2`,
        [TEST_LABEL, SESSION_D],
      );
      assert.equal(rows[0].n, 1, "an episode raw over 1MB must not kill the pipeline");
    });

    await t.test("the SSN never reached the database, in raw or in any span", async () => {
      const { rows } = await client.query(
        `select e.raw, string_agg(v.quote, ' ') as quotes
         from brain_dev.episodes e
         join brain_dev.sources s on s.id = e.source_id
         left join brain_dev.evidence v on v.episode_id = e.id
         where s.label = $1 and split_part(e.source_locator, ':sync:', 1) = $2
         group by e.raw`,
        [TEST_LABEL, SESSION_A],
      );
      assert.equal(rows.length, 1);
      for (const r of rows) {
        assert.ok(!r.raw.includes("123-45-6789"));
        assert.ok(!(r.quotes ?? "").includes("123-45-6789"));
        assert.ok(r.raw.includes("[REDACTED:ssn_pattern]"), "the placeholder marks where the filter fired");
      }
    });

    await t.test("no machine-injected text landed as evidence", async () => {
      const { rows } = await client.query(
        `select count(*)::int as n from brain_dev.evidence v
         join brain_dev.episodes e on e.id = v.episode_id
         join brain_dev.sources s on s.id = e.source_id
         where s.label = $1 and (v.quote like '%system-reminder%' or v.quote like '%tool_result%')`,
        [TEST_LABEL],
      );
      assert.equal(rows[0].n, 0);
    });

    await t.test("re-running the ingester is idempotent", async () => {
      const before = await client.query(
        `select count(*)::int as n from brain_dev.evidence v
         join brain_dev.episodes e on e.id = v.episode_id
         join brain_dev.sources s on s.id = e.source_id where s.label = $1`,
        [TEST_LABEL],
      );
      run();
      const after = await client.query(
        `select count(*)::int as n from brain_dev.evidence v
         join brain_dev.episodes e on e.id = v.episode_id
         join brain_dev.sources s on s.id = e.source_id where s.label = $1`,
        [TEST_LABEL],
      );
      assert.equal(after.rows[0].n, before.rows[0].n);
    });

    await t.test("the ingest summary reports what was skipped, never silently", () => {
      assert.match(firstRun, /ingested/i);
      assert.match(firstRun, /allowlist/i);
      assert.match(firstRun, /excluded/i);
    });

    await t.test("codex sessions flow through the same pipeline, gated by cwd allowlist", async () => {
      const { rows } = await client.query(
        `select e.source_locator from brain_dev.episodes e
         join brain_dev.sources s on s.id = e.source_id
         where s.label = $1`,
        [CODEX_TEST_LABEL],
      );
      const locators = rows.map((r) => r.source_locator);
      assert.ok(locators.some(locator => locator.startsWith(`${CODEX_A}:sync:`)), "fuzzy-brain-cwd codex session must be ingested");
      assert.ok(!locators.some(locator => locator.startsWith(CODEX_B)), "other-cwd codex session must stay out");
      const spans = await client.query(
        `select v.speaker from brain_dev.evidence v
         join brain_dev.episodes e on e.id = v.episode_id
         join brain_dev.sources s on s.id = e.source_id
         where s.label = $1 order by v.start_offset`,
        [CODEX_TEST_LABEL],
      );
      assert.deepEqual(spans.rows.map((r) => r.speaker), ["tony", "assistant"]);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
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
  // Two 2.5 MB episodes cross the byte cap well before the eight-session limit.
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
