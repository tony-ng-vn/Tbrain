import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sandbox } from "./helpers/transport.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
import { productionServices } from "../scripts/fuzzy-brain-mcp.mjs";

test("both servers enforce recall scope and distinguish pending indexing from committed storage", async t => {
  const { cli, portable, env, start } = await sandbox(t);
  const source_id = cli("add-source", { kind: "test", label: "scope" }).id;
  env.TBRAIN_ALLOWED_SOURCE_IDS = source_id;
  const question = "syntheticscopetransport", at = "2026-09-24T02:00:00.000Z";
  const transfer = fixture({ source_id });
  for (const message of transfer.messages) Object.assign(message, { at, text: question });
  const receipt = cli("import-transfer", transfer, "--authorize");
  assert.equal(receipt.state, "committed");
  assert.ok(cli("add-node", { title: question, raw: question }).id);
  const receipt_id = receipt.id;
  for (const script of ["fuzzy-brain-mcp", "tbrain-mcp"]) await t.test(script, async () => {
    const { call, list } = await start(script);
    const tools = await list();
    const tool = name => tools.find(item => item.name === name);
    assert.equal(tool("index_status").annotations.readOnlyHint, true);
    const status = await call("index_status", { receipt_id });
    assert.equal(status.evidence.pending, 2);
    assert.equal(status.semantic_index.state, "pending");
    await call("index_status", { source_id, receipt_id }, true);
    await call("index_status", { receipt_id: randomUUID() }, "not_found");
    const filters = { question, source_id, role: "user", from: at, until: at };
    for (const key of [...Object.keys(filters), "layer"]) assert.ok(tool("recall").inputSchema.properties[key], key);
    const result = await call("recall", filters);
    assert.deepEqual(result.hits.map(hit => hit.provenance.evidence_id), [receipt.evidence_ids[0]]);
    assert.equal(result.scope.layer, "evidence");
    assert.equal(result.scope.source_id, source_id);
    await call("recall", { question, layer: "nodes", role: "user" }, "invalid");
  });
  assert.equal(portable(["index-status", "--receipt-id", receipt_id]).evidence.pending, 2);
  assert.throws(() => portable(["index-status", "--limit", "4"]), e => JSON.parse(e.stderr).error.code === "invalid");
});

test("contradictory scope is rejected before the resident service opens storage", async t => {
  const pool = { withClient: t.mock.fn(() => assert.fail("unexpected database access")) };
  const services = productionServices({ pool });
  await assert.rejects(async () => services.recall("question", { layer: "nodes", role: "user" }), { code: "invalid" });
  assert.equal(pool.withClient.mock.callCount(), 0);
});
