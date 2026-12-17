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

test("resident recall follows committed edits and contradictory edges across a restart without embeddings", async t => {
  const { start, sql } = await sandbox(t);
  // Model unavailability must exercise the actual text-only path on every machine.
  const offline = `import { env } from ${JSON.stringify(import.meta.resolve("@huggingface/transformers"))};
    env.allowLocalModels = false; env.allowRemoteModels = false;`;
  const open = () => start("tbrain-mcp", { NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(offline) });
  const marker = "copper orchard";
  const anchor = randomUUID(), other = randomUUID();
  await sql(`insert into brain_dev.nodes(id,type,title,raw,body) values
    ($1,'note',$3,$3,'Monday'), ($2,'note','Opposing schedule','Tuesday','Tuesday')`, anchor, other, marker);
  await sql(`insert into brain_dev.nodes(type,title,raw,body)
    select 'note','Similar entry',$1,$1 from generate_series(1,12)`, marker);
  const ask = async server => {
    const answer = await server.call("recall", { question: marker, layer: "nodes" });
    assert.match(answer.note, /vector lane unavailable/);
    assert.equal(answer.hits.length, 10);
    assert.equal(answer.hits[0].node_id, anchor);
    return answer;
  };
  const server = await open();
  const first = await ask(server);
  assert.equal(first.state, "supported");
  assert.equal(first.hits[0].body, "Monday");
  assert.ok(!first.hits.some(h => h.node_id === other));
  const changed = async (server, body, reason) => {
    const answer = await ask(server);
    assert.equal(answer.state, "conflicting");
    assert.equal(answer.hits[0].body, body);
    assert.equal(answer.hits[0].edges[0].why, reason);
    assert.ok(answer.hits.some(h => h.node_id === other));
  };
  const reason = "contradicts: a different day";
  await sql("insert into brain_dev.edges(source,target,why) values($1,$2,$3)", anchor, other, reason);
  await sql("update brain_dev.nodes set body='Wednesday' where id=$1", anchor);
  await changed(server, "Wednesday", reason);
  // Simulate an unavailable index on the disposable database only. A failed
  // live read must never substitute the previously successful answer.
  await sql("alter table brain_dev.nodes rename to hidden_nodes");
  await server.call("recall", { question: marker, layer: "nodes" }, "unavailable");
  await sql("alter table brain_dev.hidden_nodes rename to nodes");
  await changed(server, "Wednesday", reason);
  await server.close();
  // No reader is listening for writes while the server is down.
  await sql("update brain_dev.nodes set body='Thursday' where id=$1", anchor);
  const revised = "contradicts: confirmed schedule conflict";
  await sql("update brain_dev.edges set why=$2 where source=$1", anchor, revised);
  await changed(await open(), "Thursday", revised);
});
