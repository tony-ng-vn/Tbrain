import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
import { importTransfer, readArchive } from "../scripts/lib/tbrain-store.mjs";
import { indexStatus } from "../scripts/lib/index-status.mjs";

test("scale migration backfills old installations, preserves sources and requires rehearsal", async t => {
  const { client, url } = await isolatedDatabase(t);
  const migrate = (schema, ...args) => promisify(execFile)(process.execPath, ["scripts/scale-migrate.mjs", ...args], {
    env: { ...process.env, DATABASE_URL: url, DATABASE_URL_DEV: url, BRAIN_SCHEMA: schema }, timeout: 20000,
  });
  await client.query("set search_path=brain_dev,public");
  await client.query("drop trigger archive_project on archive_records");
  await client.query("drop table archive_message_meta, archive_headers");
  const packet = fixture();
  await client.query("insert into sources(id,kind,label) values ($1,'test','old')", [packet.source_id]);
  const receipt = await importTransfer(client, "brain_dev", packet, { authorized: true, allowedSourceIds: [packet.source_id] });
  await client.query("drop table read_counts");
  const status = await indexStatus(client, "brain_dev");
  const page = await readArchive(client, "brain_dev", { id: receipt.id });
  const original = async () => (await client.query("select to_jsonb(a) from archive_records a")).rows;
  const before = await original();
  for (let i = 0; i < 2; i++) {
    await migrate("brain_dev");
    assert.deepEqual(await original(), before);
    assert.deepEqual(await indexStatus(client, "brain_dev"), status);
    assert.deepEqual(await readArchive(client, "brain_dev", { id: receipt.id }), page);
    assert.equal((await client.query("select count(*)::int n from archive_message_meta")).rows[0].n, packet.messages.length);
  }
  await assert.rejects(migrate("public"), /--authorize-production/);
  await client.query("alter table archive_messages rename to missing_messages");
  await assert.rejects(migrate("public", "--authorize-production"), /Read projections migration failed/);
  assert.equal((await client.query("select to_regclass('public.graph_generation') as name")).rows[0].name, null);
});
