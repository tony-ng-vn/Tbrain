import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { loadEnvLocal } from "./helpers/local-env.mjs";
import { schemaTests } from "./helpers/schema-tests.mjs";
import { sandbox } from "./helpers/transport.mjs";

loadEnvLocal();

test("evidence store schema and constraints", async t => {
  const { sql, transaction, reject, insertEpisode } = await schemaTests(t);
  const source = "insert into brain_dev.sources(kind,label) values ($1,$2)";
  const episode = "insert into brain_dev.episodes(source_id,raw,source_locator) values ($1,$2,$3)";
  const span = `insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset,speaker,redaction_reason)
    values ($1,$2,$3,$4,$5,$6)`;
  const foreignKey = "23503", unique = "23505";
  for (const table of ["sources", "episodes", "evidence"]) {
    assert.ok((await sql("select to_regclass($1) as name", "brain_dev." + table))[0].name, table);
  }

  await transaction("source defaults, identity, nonblank fields and exclusions", async () => {
    const label = randomUUID();
    const defaults = await sql(source + " returning sync_cursor,last_synced_at,exclusions", "test", label);
    assert.deepEqual(defaults, [{ sync_cursor: null, last_synced_at: null, exclusions: [] }]);
    await reject(source, ["test", label], unique);
    for (const pair of [[" ", label], ["test", " "]]) await reject(source, pair);
    await reject("insert into brain_dev.sources(kind,label,exclusions) values ('x','y','{}')");
  });

  await transaction("episodes need a source, text, ordered timestamps and unique non-null locators", async () => {
    const [{ id }] = await sql(source + " returning id", "test", randomUUID());
    await reject(episode, [randomUUID(), "hello", null], foreignKey);
    await reject(episode, [id, "   ", null]);
    const dated = "insert into brain_dev.episodes(source_id,raw,occurred_at,occurred_until) values ($1,'hi',$2,$3)";
    const at = "2026-07-13T12:00:00Z";
    await reject(dated, [id, at, "2026-07-13T11:00:00Z"]);
    assert.ok((await sql(dated + " returning id", id, at, at))[0].id);
    for (const locator of ["one", null, null]) await sql(episode, id, "test", locator);
    await reject(episode, [id, "again", "one"], unique);
  });

  await transaction("evidence needs a parent, text, ordered offsets and unique spans", async () => {
    const id = await insertEpisode("hello world");
    await reject(span, [randomUUID(), "hi", 0, 2, null, null], foreignKey);
    for (const [quote, start, end, speaker = null, reason = null] of [
      ["   ", 0, 3], ["hi", -1, 2], ["hi", 5, 5], ["hi", 5, 3], ["hi", 0, 2, " "], ["hi", 0, 2, null, " "],
    ]) await reject(span, [id, quote, start, end, speaker, reason]);
    const params = [id, "hello", 0, 5, null, null];
    assert.deepEqual(await sql(span + " returning speaker", ...params), [{ speaker: null }]);
    await reject(span, params, unique);
    await reject("delete from brain_dev.episodes where id=$1", [id], foreignKey);
  });

  await transaction("only redacted quotes can differ in length and must use the exact placeholder", async () => {
    const id = await insertEpisode("my ssn is 123-45-6789 ok");
    await sql(span, id, "my", 0, 2, null, null);
    const reason = "ssn_pattern";
    await reject(span, [id, "123-45-6789", 10, 21, null, reason]);
    await sql(span, id, "[REDACTED:ssn_pattern]", 10, 21, null, reason);
    assert.deepEqual(await sql(`select id from brain_dev.evidence where episode_id=$1
      and redaction_reason is null and end_offset-start_offset <> char_length(quote)`, id), []);
  });

  await transaction("repeated sender deletion preserves the first timestamp", async () => {
    const episodeId = await insertEpisode("hello");
    const [{ id }] = await sql(span + " returning id", episodeId, "hello", 0, 5, null, null);
    const stamp = "update brain_dev.evidence set sender_deleted_at=now() where id=$1 and sender_deleted_at is null returning sender_deleted_at";
    const first = await sql(stamp, id);
    assert.ok(first[0].sender_deleted_at);
    assert.deepEqual(await sql(stamp, id), []);
    assert.deepEqual(await sql("select sender_deleted_at from brain_dev.evidence where id=$1", id), first);
  });
});

test("add-episode preserves order and rolls back only invalid entries in a batch", async t => {
  const { cli, sql } = await sandbox(t);
  const source_id = cli("add-source", { kind: "test", label: "batch" }).id;
  const batch = ["first", "invalid", "last"].map(source_locator => ({ source_id, source_locator, raw: "raw " + source_locator }));
  batch[1].evidence = [{ quote: "bad span", start_offset: 5, end_offset: 2 }];
  const results = cli("add-episode", batch);
  const locators = rows => rows.map(row => row.source_locator);
  assert.deepEqual(locators(results), locators(batch));
  // A raw echo per batch item can overflow the child process buffer.
  for (const entry of [results[0], results[2]]) {
    assert.ok(entry.id);
    assert.deepEqual(Object.keys(entry).sort(), ["evidence_count", "id", "source_locator"]);
  }
  assert.match(results[1].error, /^[^\n]+$/);
  assert.equal(results[1].id, undefined);
  assert.deepEqual(locators(await sql("select source_locator from brain_dev.episodes order by source_locator")), ["first", "last"]);
  const single = cli("add-episode", { source_id, source_locator: "single", raw: "single raw text" });
  assert.ok(single.id);
  assert.equal(single.raw, "single raw text");
});
