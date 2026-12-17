import { tempDirectory } from "./helpers/temp-directory.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import * as sync from "../scripts/fusion-sync.mjs";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";
import { createOperationJournal } from "../scripts/lib/operation-journal.mjs";
const run = promisify(execFile);

test("background failure logs omit captured child output and private errors", () => {
  assert.equal(typeof sync.logSyncFailure, "function");
  const lines = [], original = console.error;
  console.error = value => lines.push(value);
  try { sync.logSyncFailure("ingest", Object.assign(new Error("PRIVATE source and credential"), { stdout: "PRIVATE conversation", code: "invalid" })); }
  finally { console.error = original; }
  assert.equal(JSON.parse(lines[0]).stage, "ingest");
  assert.equal(JSON.parse(lines[0]).error_code, "invalid");
  assert.doesNotMatch(lines.join("\n"), /PRIVATE/);
});

test("background sync records only valid capture runs", async t => {
  const database = await isolatedDatabase(t);
  const home = tempDirectory(t);
  const directory = join(home, "traces");
  const env = { HOME: home, USER: process.env.USER, PATH: process.env.PATH, DATABASE_URL: database.url, DATABASE_URL_DEV: database.url,
    BRAIN_SCHEMA: "brain_dev", TBRAIN_TRACE: "1", TBRAIN_TRACE_DIR: directory };
  const script = fileURLToPath(new URL("../scripts/fusion-sync.mjs", import.meta.url));
  try { await run(process.execPath, [script], { env, timeout: 30000 }); }
  catch (error) { assert.equal(error.killed, false); assert.equal(error.code, 1); }
  const { traces } = await createOperationJournal({ directory }).list({ limit: 100 });
  const parent = traces.find(trace => trace.start.operation === "sync");
  assert.ok(parent, "the sync itself needs an observed result");
  assert.equal(parent.start.entry_point, "sync_cli");
  assert.ok(parent.finish);
  await assert.rejects(run(process.execPath, [script, "--misspelled-flag"], { env, timeout: 30000 }), error => error.code === 1);
  const help = await run(process.execPath, [script, "--help"], { env, timeout: 30000 });
  assert.equal(JSON.parse(help.stdout).state, "help");
  const after = (await createOperationJournal({ directory }).list({ limit: 100 })).traces;
  assert.equal(after.filter(trace => trace.start.operation === "session_capture").length, traces.filter(trace => trace.start.operation === "session_capture").length, "invalid arguments must not start capture");
});
