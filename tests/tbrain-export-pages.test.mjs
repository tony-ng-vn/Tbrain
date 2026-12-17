import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
import { importTransfer, readSource } from "../scripts/lib/tbrain-store.mjs";
import { productionTbrainServices } from "../scripts/tbrain-mcp.mjs";

test("uncached exports transfer only overlapping chunks with exact UTF-16 offsets", async t => {
  const { client } = await isolatedDatabase(t);
  const oldSchema = process.env.BRAIN_SCHEMA;
  process.env.BRAIN_SCHEMA = "brain_dev";
  t.after(() => {
    if (oldSchema === undefined) delete process.env.BRAIN_SCHEMA;
    else process.env.BRAIN_SCHEMA = oldSchema;
  });
  const packet = fixture();
  packet.coverage.kind = "source_export";
  const text = "a".repeat(8191) + "\u{1f680}" + "e\u0301\r\n\u{1f600}\u4e2d".repeat(65000);
  packet.original = { media_type: "application/jsonl", text };
  await client.query("insert into brain_dev.sources(id,kind,label) values ($1,'test','export')", [packet.source_id]);
  const receipt = await importTransfer(client, "brain_dev", packet, { authorized: true, allowedSourceIds: [packet.source_id] });
  const results = [];
  const measured = { async query(...args) {
    const result = await client.query(...args);
    results.push(Buffer.byteLength(JSON.stringify(result.rows)));
    return result;
  } };
  const pool = { withClient: fn => fn(measured), close: async () => {} };
  const services = productionTbrainServices({}, { pool, cacheSources: false });
  t.after(() => services.close());
  for (const [i,offset] of [0,8191,8192,8193,123456,text.length-1,text.length,Number.MAX_SAFE_INTEGER].entries()) {
    const limit = i === 1 ? 1 : 12000;
    const args = { id: i % 2 ? receipt.id : receipt.episode_id, offset, limit };
    const page = await services.readSource(args);
    assert.equal(page.text, text.slice(offset,offset+limit));
    assert.equal(page.total_characters, text.length);
    assert.equal(page.next_offset, offset+limit<text.length ? offset+limit : null);
    assert.equal(page.media_type, packet.original.media_type);
    assert.deepEqual(page.coverage,packet.coverage);
    assert.equal(results.length, i+1);
    assert.ok(results.at(-1)<100000, "downloaded unrelated source text");
  }
  await client.query("delete from brain_dev.archive_export_pages where start_unit=8191");
  const args = { id:receipt.id, offset:8191, limit:100 };
  assert.equal((await readSource(client,"brain_dev",args)).text,text.slice(8191,8291));
  assert.equal(results.length,8);
  await client.query("begin; set local search_path=brain_dev,public");
  await client.query(await readFile(new URL("../scripts/export-pages.sql", import.meta.url),"utf8"));
  await client.query("commit");
  const rows = (await client.query("select content from brain_dev.archive_export_pages order by start_unit")).rows;
  assert.equal(rows.map(r=>r.content).join(""),text);
  assert.equal((await readSource(measured,"brain_dev",args)).text,text.slice(8191,8291));
  assert.ok(results.at(-1)<100000);
});

test("the migration backfills retained text only and does not change receipts", async t => {
  const { client } = await isolatedDatabase(t);
  await client.query("set search_path=brain_dev,public");
  await client.query("drop trigger archive_export_insert on archive_records");
  const packet = fixture();
  packet.coverage.kind = "source_export";
  packet.original = { media_type: "text/plain", text: "synthetic 123-45-6789 evidence" };
  await client.query("insert into sources(id,kind,label) values ($1,'test','legacy')", [packet.source_id]);
  const receipt = await importTransfer(client, "brain_dev", packet, { authorized: true, allowedSourceIds: [packet.source_id] });
  const before = await readSource(client, "brain_dev", { id: receipt.id });
  const record = (await client.query("select receipt from archive_records")).rows[0].receipt;
  assert.doesNotMatch(before.text, /123-45-6789/);
  assert.ok(before.redactions.length);
  const migration = await readFile(new URL("../scripts/export-pages.sql", import.meta.url),"utf8");
  for (let i=0; i<2; i++) {
    await client.query("begin");
    await client.query(migration);
    await client.query("commit");
    assert.deepEqual(await readSource(client, "brain_dev", { id: receipt.episode_id }),before);
    assert.deepEqual((await client.query("select content from archive_export_pages")).rows, [{content:before.text}]);
    assert.deepEqual((await client.query("select receipt from archive_records")).rows[0].receipt, record);
  }
});
