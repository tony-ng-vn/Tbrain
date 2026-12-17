import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const { CLIENT_GUARDRAILS, makeClient } = await import(pathToFileURL(join(root, "scripts", "brain.mjs")));
const { CLI_EXEC_OPTS } = await import(pathToFileURL(join(root, "scripts", "lib", "brain-cli.mjs")));

const FAKE_URL = "postgresql://user:pw@host:5432/db";

test("makeClient: every client is born with connect and query timeouts", () => {
  const client = makeClient({ connectionString: FAKE_URL });
  const p = client.connectionParameters;
  assert.equal(p.query_timeout, CLIENT_GUARDRAILS.query_timeout);
  assert.ok(CLIENT_GUARDRAILS.query_timeout > 0);
  // Client-side only: the Polygres pooler rejects statement_timeout as a
  // startup parameter, so it must never reappear in the guardrails.
  assert.ok(!("statement_timeout" in CLIENT_GUARDRAILS));
  assert.ok(!p.statement_timeout);
  assert.ok(CLIENT_GUARDRAILS.connectionTimeoutMillis > 0);
  assert.ok(CLIENT_GUARDRAILS.connectionTimeoutMillis <= 30_000);
  assert.equal(p.keepalives, 1);
});

test("makeClient: callers with a real reason can lift a guardrail", () => {
  // migrate.mjs disables the query cap: a fresh HNSW index build is
  // legitimately slow and must not be killed mid-DDL.
  const client = makeClient({ connectionString: FAKE_URL, query_timeout: 0 });
  // pg normalizes a 0 cap to false; either way means "no cap".
  assert.ok(!client.connectionParameters.query_timeout);
});

test("brain-cli: shell-outs to brain.mjs carry a timeout and the batch-sized buffer", () => {
  assert.ok(CLI_EXEC_OPTS.timeout > 0);
  assert.ok(CLI_EXEC_OPTS.timeout <= 10 * 60 * 1000);
  assert.ok(CLI_EXEC_OPTS.maxBuffer >= 64 * 1024 * 1024);
});

test("brain-cli uses the absolute current Node executable for launchd", async () => {
  const source = await import("node:fs").then(({ readFileSync }) =>
    readFileSync(join(root, "scripts", "lib", "brain-cli.mjs"), "utf8"),
  );
  assert.match(source, /execFileSync\(process\.execPath/);
  assert.doesNotMatch(source, /execFileSync\(["']node["']/);
});

test("the watch sweep resolves npx absolutely, and hands the child a Node to run", async () => {
  const source = await import("node:fs").then(({ readFileSync }) =>
    readFileSync(join(root, "scripts", "sweep-watch-items.mjs"), "utf8"),
  );
  // Same lesson as brain-cli above, one layer out: launchd's PATH has
  // neither npx nor the node its shebang goes looking for.
  assert.doesNotMatch(source, /execFileSync\(["']npx["']/);
  assert.match(source, /execFileSync\(resolveNpxPath\(\)/);
  assert.match(source, /PATH: `\$\{dirname\(process\.execPath\)\}/);
});
