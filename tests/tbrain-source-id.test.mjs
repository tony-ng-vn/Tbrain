import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { connect } from "./helpers/transport.mjs";
import { createTbrainServer, productionTbrainServices, tbrainRuntimeConfig } from "../scripts/tbrain-mcp.mjs";
import { importTransfer, readReceipt } from "../scripts/lib/tbrain-store.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";
import { makeClient } from "../scripts/brain.mjs";

const SOURCE = "abcdefab-abcd-4abc-8abc-abcdefabcdef";

test("capture recognizes the same source UUID in either letter case", async t => {
  const db = await isolatedDatabase(t);
  await db.client.query("insert into brain_dev.sources(id,kind,label) values($1,'test','Identifier case test')", [SOURCE]);
  const packet = fixture({ source_id: SOURCE.toUpperCase(), source_key: "case-upper" });
  await t.test("storage authorization accepts the same identifier without changing source bytes", async () => {
    const first = await importTransfer(db.client, "brain_dev", packet, { authorized: true, allowedSourceIds: [SOURCE] });
    assert.equal(first.state, "committed");
    assert.equal(first.source_id, packet.source_id);
    assert.equal((await readReceipt(db.client, "brain_dev", first.id)).digest, first.digest);
    const replay = await importTransfer(db.client, "brain_dev", packet, { authorized: true, allowedSourceIds: [SOURCE] });
    assert.equal(replay.id, first.id);
    assert.equal(replay.replayed, true);
    const lower = { ...packet, source_id: SOURCE, source_key: "case-lower" };
    assert.equal((await importTransfer(db.client, "brain_dev", lower, { authorized: true, allowedSourceIds: [SOURCE.toUpperCase()] })).state, "committed");
  });
  await t.test("an uppercase source can append a revision to its own saved record", async () => {
    const original = await importTransfer(db.client, "brain_dev", packet, { authorized: true, allowedSourceIds: [packet.source_id] });
    const changed = { ...packet, revision: "2", relation: { receipt_id: original.id.toUpperCase(), kind: "supplements", note: "A supplied follow-up." } };
    const next = await importTransfer(db.client, "brain_dev", changed, { authorized: true, allowedSourceIds: [packet.source_id] });
    assert.equal(next.state, "committed");
    assert.notEqual(next.id, original.id);
  });
  await t.test("case variants share one revision lock and retain exact-packet conflict checks", async () => {
    const clients = [makeClient({ connectionString: db.url }), makeClient({ connectionString: db.url })];
    try {
      await Promise.all(clients.map(client => client.connect()));
      const source_key = "case-concurrent";
      const deliveries = await Promise.allSettled(clients.map((client, index) => importTransfer(client, "brain_dev",
        { ...packet, source_key, source_id: index ? SOURCE : SOURCE.toUpperCase() },
        { authorized: true, allowedSourceIds: [SOURCE, SOURCE.toUpperCase()] })));
      assert.equal(deliveries.filter(item => item.status === "fulfilled").length, 1);
      assert.equal(deliveries.find(item => item.status === "rejected").reason.code, "conflict");
      assert.equal((await db.client.query("select count(*)::int as n from brain_dev.archive_records where source_key=$1", [source_key])).rows[0].n, 1);
    } finally { await Promise.all(clients.map(client => client.end())); }
  });
  await t.test("MCP preparation and capture honor configured identity rather than casing", async t => {
    const original = process.env.BRAIN_SCHEMA;
    process.env.BRAIN_SCHEMA = "brain_dev";
    t.after(() => { if (original === undefined) delete process.env.BRAIN_SCHEMA; else process.env.BRAIN_SCHEMA = original; });
    let borrows = 0;
    const services = productionTbrainServices({ allowCapture: true, allowedSourceIds: [SOURCE] }, {
      pool: { withClient: fn => { borrows++; return fn(db.client); }, close: async () => {} },
    });
    const { call } = await connect(t, createTbrainServer(services, { allowCapture: true, allowedSourceIds: [SOURCE] }));
    t.after(() => services.close());
    await call("prepare_capture", {
      source_id: packet.source_id, source_key: "case-test", revision: "1", platform: "test", messages: [{ role: "user", text: "Supplied words." }],
    });
    const saved = await call("archive_day", { transfer: { ...packet, source_key: "case-mcp" } });
    assert.equal(saved.source_id, packet.source_id);
    assert.equal(saved.replayed, false);
    await call("archive_day", { transfer: { ...packet, source_id: randomUUID() } }, "unauthorized");
    assert.equal(borrows, 1);
  });
});

test("runtime configuration advertises one canonical UUID for duplicate case variants", () => {
  const config = tbrainRuntimeConfig({ TBRAIN_ALLOW_CAPTURE: "1", TBRAIN_ALLOWED_SOURCE_IDS: ` ${SOURCE},${SOURCE.toUpperCase()} ` });
  assert.deepEqual(config, {allowCapture:true, allowedSourceIds:[SOURCE]});
});
