import test from "node:test";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { addMemoryNode, completeMemoryNodes, readWriteReceipt } from "../scripts/lib/memory-writes.mjs";
import { importTransfer, readSource } from "../scripts/lib/tbrain-store.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
import { tempDirectory } from "./helpers/temp-directory.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupDatabase, connectionEnvironment, validateRestoreTarget } from "../scripts/tbrain-backup.mjs";

const local = "postgresql://tester:secret@127.0.0.1:55439/tbrain_restore_example";

test("backup connection settings reject URL overrides and keep credentials in environment", () => {
  const env = connectionEnvironment(local, { PATH: "/bin", PGHOST: "other", PGSERVICE: "production", DATABASE_URL: "private" });
  assert.equal(env.PGHOST, "127.0.0.1");
  assert.equal(env.PGPORT, "55439");
  assert.equal(env.PGPASSWORD, "secret");
  assert.equal(env.PGSERVICE, undefined);
  assert.equal(env.DATABASE_URL, undefined);
  assert.throws(() => connectionEnvironment(`${local}?host=remote.example`), /unsupported connection parameter/);
  assert.throws(() => connectionEnvironment("not a URL"), /PostgreSQL URL/);
});

test("backup accepts validated JavaScript driver hints without forwarding them to libpq", () => {
  const env = connectionEnvironment(`${local}?pgbouncer=true&uselibpqcompat=true&sslmode=require`);
  assert.equal(env.PGSSLMODE, "require");
  assert.equal(env.PGBOUNCER, undefined);
  assert.equal(env.PGUSELIBPQCOMPAT, undefined);
  assert.throws(() => connectionEnvironment(`${local}?pgbouncer=maybe`), /invalid driver hint/);
  assert.throws(() => connectionEnvironment(`${local}?uselibpqcompat=1`), /invalid driver hint/);
});

test("restore accepts only explicit loopback test databases", () => {
  validateRestoreTarget(local);
  for (const url of [undefined, "postgresql://u@remote.example/tbrain_restore_example", "postgresql://u@localhost/brain", `${local}?host=remote.example`]) {
    assert.throws(() => validateRestoreTarget(url));
  }
});

test("backup selects the whole named schema and extensions into a private exclusive file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tbrain-backup-unit-"));
  const output = join(dir, "brain.dump");
  let call;
  const result = await backupDatabase({ databaseUrl: local, output, schema: "brain_dev", run: async (...args) => { call = args; } });
  assert.equal(result.status, "backed_up");
  assert.equal((await stat(output)).mode & 0o777, 0o600);
  assert.equal(call[0], "pg_dump");
  assert.ok(call[1].includes("--schema=brain_dev"));
  assert.ok(call[1].includes("--extension=*"));
  assert.ok(call[1].includes("--format=custom"));
  assert.ok(!call[1].join(" ").includes("secret"));
  assert.ok(!call[1].some((arg) => arg.startsWith("--exclude")));
  await assert.rejects(backupDatabase({ databaseUrl: local, output }), /exist/i);
});

test("backup rejects repository paths and symlink paths into the repository", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tbrain-backup-path-"));
  const repo = join(dir, "repo");
  await import("node:fs/promises").then(({ mkdir }) => mkdir(repo));
  await symlink(repo, join(dir, "alias"));
  for (const output of [join(repo, "brain.dump"), join(dir, "alias", "brain.dump")]) {
    await assert.rejects(backupDatabase({ databaseUrl: local, output, repositoryRoot: repo }), /outside the repository/);
  }
});

test("failed backup removes partial output and hides tool diagnostics", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tbrain-backup-failure-"));
  const output = join(dir, "brain.dump");
  await assert.rejects(backupDatabase({ databaseUrl: local, output, run: async () => { await writeFile(output, "partial secret source"); throw new Error("tool failed"); } }), /tool failed/);
  await assert.rejects(readFile(output), /ENOENT/);
});

test("restore preserves graph history, reminders, receipts, archive permissions and extension types", {
  skip: !process.env.TBRAIN_BACKUP_TEST_SOURCE_URL || !process.env.TBRAIN_BACKUP_TEST_TARGET_URL,
}, async t => {
  const sourceUrl = process.env.TBRAIN_BACKUP_TEST_SOURCE_URL;
  const targetUrl = process.env.TBRAIN_BACKUP_TEST_TARGET_URL;
  validateRestoreTarget(sourceUrl);
  validateRestoreTarget(targetUrl);
  assert.notEqual(sourceUrl, targetUrl);
  const { default: pg } = await import("pg");
  const { restoreDatabase } = await import("../scripts/tbrain-backup.mjs");
  const source = new pg.Client({ connectionString: sourceUrl });
  const target = new pg.Client({ connectionString: targetUrl });
  const raw = "  exact first line\nsecond line with 'quotes' and cafe\u0301\n";
  const dir = tempDirectory(t);
  await source.connect();
  await target.connect();
  try {
    const schema = "brain_dev";
    await source.query("create schema brain_dev; set search_path=brain_dev,public");
    for (const file of ["schema.sql", "memory-schema.sql", "tbrain-schema.sql", "session-schema.sql", "recall-schema.sql", "page-indexes.sql"]) {
      await source.query(await readFile(new URL("../scripts/" + file, import.meta.url), "utf8"));
    }
    await source.query("begin");
    await source.query(await readFile(new URL("../scripts/scale-schema.sql", import.meta.url), "utf8"));
    await source.query(await readFile(new URL("../scripts/export-pages.sql", import.meta.url), "utf8"));
    await source.query("commit");
    await source.query("create table backup_future_table (raw text, embedding vector(3))");
    await source.query("insert into backup_future_table values ($1, '[1,2,3]')", [raw]);

    const at = "2027-03-14T01:59:59.999-08:00", after = "2027-03-14T03:00:00.000-07:00";
    const story = { request_id: randomUUID(), title: "Original", raw, body: "Readable", deadline_at: at };
    const interrupted = { query: async (...args) => {
      const result = await source.query(...args);
      if (args[0] === "commit") throw new Error("lost response");
      return result;
    } };
    await assert.rejects(addMemoryNode(interrupted, schema, story), /lost response/);
    const receipt = await readWriteReceipt(source, schema, story.request_id);
    const second = await addMemoryNode(source, schema, { title: "Next", raw: "Follow up", deadline_at: at });
    await source.query("insert into edges(source,target,why) values($1,$2,$3)", [second.id, receipt.id, "  This follows the original.\n"]);
    const cli = (url, TZ, args, input) => JSON.parse(execFileSync(process.execPath, ["scripts/brain.mjs", ...args], {
      env: { ...process.env, DATABASE_URL: url, DATABASE_URL_DEV: url, BRAIN_SCHEMA: schema, TBRAIN_TRACE: "0", TZ },
      input: JSON.stringify(input), encoding: "utf8",
    }));
    cli(sourceUrl, "UTC", ["clear-deadline", receipt.id], { raw: "Clear this date." });
    cli(sourceUrl, "Asia/Tokyo", ["set-deadline", receipt.id], { due_at: after, raw: "Use this new date.", origin: "explicit" });
    const done = { request_id: randomUUID(), node_ids: [receipt.id], raw: "  Finish it.\n", occurred_at: after };
    await completeMemoryNodes(source, schema, done);

    const packet = fixture({ original: { media_type: "text/plain", text: raw } });
    packet.coverage.kind = "source_export";
    const allowed = { authorized: true, allowedSourceIds: [packet.source_id] };
    await source.query("insert into sources(id,kind,label,exclusions) values($1,'test','backup',$2)",
      [packet.source_id, JSON.stringify([{ kind: "topic", value: "excluded-topic" }])]);
    const first = await importTransfer(source, schema, packet, allowed);
    const revision = fixture({ revision: "2", relation: { receipt_id: first.id, kind: "correction", note: "Correction." } });
    revision.messages[0].text = "Correction: sculpture.";
    const corrected = await importTransfer(source, schema, revision, allowed);
    const output = join(dir, "full.dump");
    await backupDatabase({ databaseUrl: sourceUrl, output, schema });
    await restoreDatabase({ databaseUrl: targetUrl, input: output });
    const { rows } = await target.query("select raw, embedding::text from brain_dev.backup_future_table");
    assert.deepEqual(rows, [{ raw, embedding: "[1,2,3]" }]);
    assert.deepEqual(await addMemoryNode(target, schema, story), { ...receipt, replayed: true });
    await assert.rejects(addMemoryNode(target, schema, { ...story, raw: "changed" }), { code: "conflict" });
    assert.deepEqual(await completeMemoryNodes(target, schema, done),
      { ...await readWriteReceipt(source, schema, done.request_id), replayed: true });
    assert.equal((await readSource(target, schema, { id: first.id })).text, raw);
    assert.deepEqual(await importTransfer(target, schema, revision, allowed), { ...corrected, replayed: true });
    await assert.rejects(importTransfer(target, schema, packet), { code: "unauthorized" });
    await assert.rejects(importTransfer(target, schema, fixture({ source_key: "excluded-topic" }), allowed), { code: "excluded" });

    for (const table of ["nodes", "edges", "node_temporal_events", "memory_write_receipts", "sources",
      "episodes", "evidence", "archive_records", "archive_messages", "graph_generation", "read_counts", "archive_headers", "archive_message_meta", "archive_export_pages"]) {
      const snapshot = async db => (await db.query(`select to_jsonb(r) from brain_dev.${table} r order by 1`)).rows;
      assert.deepEqual(await snapshot(target), await snapshot(source), table);
    }
    const events = await target.query("select event_type from brain_dev.node_temporal_events where node_id=$1 order by created_at,id", [receipt.id]);
    assert.deepEqual(events.rows.map(e => e.event_type), ["deadline_set", "deadline_cleared", "deadline_set", "completed"]);
    const node = cli(targetUrl, "Pacific/Honolulu", ["get-node", receipt.id]);
    assert.equal(node.status, "completed");
    assert.equal(node.due_at, "2027-03-14T10:00:00.000Z");
    for (const [instant, bucket] of [[at, "upcoming"], [after, "overdue"]]) {
      const args = ["list-reminders", "--at=" + instant];
      const restored = cli(targetUrl, "Asia/Tokyo", args);
      assert.deepEqual(restored, cli(sourceUrl, "America/Los_Angeles", args));
      assert.deepEqual(restored[bucket].map(row => row.node_id), [second.id]);
    }
    await assert.rejects(restoreDatabase({ databaseUrl: targetUrl, input: output }), /empty database/);
  } finally {
    await source.end();
    await target.end();
  }
});
