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

test("one Tbrain connection keeps memory approval independent of archive permissions", async t => {
  const { start, cli } = await sandbox(t);
  const raw = "Remember this exact synthetic reminder by July 8 2099.";
  const args = { raw, request_id: randomUUID() };
  const read = await start("tbrain-mcp", { TBRAIN_MEMORY_ACCESS: "read" });
  const names = (await read.list()).map(tool => tool.name);
  assert.ok(names.includes("search_archive") && names.includes("list_reminders"));
  for (const name of ["remember", "mark_complete", "archive_day"]) assert.ok(!names.includes(name));
  await read.call("remember", args, true);
  await read.call("mark_complete", { node_ids: [randomUUID()], raw: "Mark complete." }, true);
  assert.deepEqual(cli("dump").nodes, []);
  const write = await start("tbrain-mcp", { TBRAIN_MEMORY_ACCESS: "write" });
  const catalog = (await write.list()).map(t => t.name);
  assert.equal(new Set(catalog).size, catalog.length);
  assert.ok(catalog.includes("mark_complete") && !catalog.includes("archive_day"));
  await write.call("remember", { ...args, raw: "Possibly this." }, /explicit remember/);
  const node = await write.call("remember", args);
  assert.equal((await read.call("get_node", { id: node.id })).raw, raw);
  const receipt = await read.call("read_write_receipt", { request_id: args.request_id });
  assert.equal(receipt.id, node.id);
  await write.close();
  const reopened = await start("tbrain-mcp", { TBRAIN_MEMORY_ACCESS: "write" });
  assert.equal((await reopened.call("remember", args)).replayed, true);
  const marked = await reopened.call("mark_complete", { node_ids: [node.id], raw: "Mark this complete.", request_id: randomUUID() });
  assert.equal(marked.events.length, 1);
  assert.equal(cli("dump").nodes.length, 1);
});
