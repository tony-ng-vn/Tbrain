import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sandbox } from "./helpers/transport.mjs";

test("approved memory survives a stdio restart, conflict, edits and completion", async t => {
  const { start, cli } = await sandbox(t);
  const server = await start("fuzzy-brain-mcp");
  const tools = await server.list();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    "get_node", "index_status", "list_reminders", "list_traces", "mark_complete", "read_evidence", "read_trace",
    "read_write_receipt", "recall", "remember", "report_outcome", "trace_status", "trace_summary",
  ]);
  const remember = tools.find(tool => tool.name === "remember");
  assert.ok(remember.inputSchema.properties.request_id);
  assert.equal(remember.annotations.idempotentHint, false);
  assert.match(server.instructions, /request_id/);
  await server.call("remember", { raw: "Maybe take a class." }, /explicit remember/);
  assert.deepEqual(cli("dump").nodes, []);
  const raw = "  remember this: walnut restoration\n  my typo: woodd.  ";
  const args = { request_id: randomUUID(), raw };
  const first = await server.call("remember", args);
  assert.equal(first.state, "committed");
  assert.equal(first.replayed, false);
  await server.close();

  const { call } = await start("fuzzy-brain-mcp");
  const id = first.id;
  const node = await call("get_node", { id });
  assert.equal(node.raw, raw);
  assert.equal(node.body, raw);
  const body = "Approved readable.";
  assert.equal(cli("set-readable", { body, raw: "attempted change" }, id).body, body);
  assert.deepEqual(await call("remember", args), { ...first, replayed: true });
  assert.deepEqual(await call("read_write_receipt", { request_id: args.request_id }), first);
  const error = await call("remember", { ...args, raw: "remember PRIVATE_CONFLICT" }, "conflict");
  assert.doesNotMatch(JSON.stringify(error), /PRIVATE_CONFLICT|postgresql|Users/);
  await call("read_write_receipt", { request_id: randomUUID() }, "not_found");
  await call("get_node", { id: randomUUID() }, "not_found");
  const completion = { request_id: randomUUID(), node_ids: [id], raw: "Please mark this complete." };
  await call("mark_complete", { ...completion, raw: "Possibly finished." }, /explicitly ask/);
  const completed = await call("mark_complete", completion);
  assert.equal(completed.events.length, 1);
  assert.equal(completed.events[0].raw, completion.raw);
  assert.deepEqual(await call("mark_complete", completion), { ...completed, replayed: true });
  const after = await call("get_node", { id });
  assert.equal(after.status, "completed");
  assert.equal(after.raw, raw);
  assert.equal(after.body, body);

  const target = cli("add-node", { request_id: randomUUID(), title: "Materials", raw: "  walnut  " });
  assert.equal(target.state, "committed");
  const edge = { source: id, target: target.id };
  assert.equal(cli("add-edge", { ...edge, why: "   " }).state, "failed");
  assert.deepEqual(cli("dump").edges, []);
  const why = "I chose this wood for the restoration.";
  const saved = cli("add-edge", { ...edge, why });
  const dump = cli("dump");
  assert.equal(dump.nodes.length, 2);
  assert.equal(dump.temporal_events.length, 1);
  assert.equal(dump.edges.length, 1);
  assert.deepEqual(saved, { id: dump.edges[0].id, ...edge, why });
  for (const key of Object.keys(saved)) assert.equal(dump.edges[0][key], saved[key]);
});
