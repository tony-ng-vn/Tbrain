import test from "node:test";
import assert from "node:assert/strict";
import { connect } from "./helpers/transport.mjs";
import { createFuzzyBrainServer, explicitTypeFromRaw, isExplicitCompletionCommand, isExplicitRememberCommand } from "../scripts/fuzzy-brain-mcp.mjs";

test("MCP write authorization checks exact user language", () => {
  assert.equal(explicitTypeFromRaw("story", "this history should be saved"), "note");
  assert.equal(explicitTypeFromRaw("startup area", "add this in my startup area"), "startup area");
  assert.equal(isExplicitRememberCommand("This is an observation."), false);
  assert.equal(isExplicitRememberCommand("Please save this observation."), true);
  assert.equal(isExplicitCompletionCommand("The finished result looks good."), false);
  assert.equal(isExplicitCompletionCommand("I finished both, please mark them complete."), true);
});

test("MCP exposes explicit writes and rejects unauthorized inputs before invoking services", async t => {
  const writes = [];
  const track = input => { writes.push(input); return { stored: true }; };
  const { call, list } = await connect(t, createFuzzyBrainServer({
    remember: track, markComplete: track, recall: () => ({ state: "missing", hits: [] }),
  }));
  const tools = await list();
  const keys = name => Object.keys(tools.find(tool => tool.name === name).inputSchema.properties).sort();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    "get_node", "index_status", "list_reminders", "mark_complete", "read_evidence", "read_write_receipt", "recall", "remember",
  ]);
  assert.deepEqual(keys("remember"), ["raw", "request_id", "type"]);
  assert.deepEqual(keys("mark_complete"), ["node_ids", "raw", "request_id"]);
  assert.equal((await call("recall", { question: "who is Evren" })).state, "missing");
  const node_ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
  await call("remember", { raw: "This is an observation about my startup." }, true);
  await call("mark_complete", { node_ids, raw: "The finished result looks good." }, true);
  assert.deepEqual(writes, []);
  const raw = "remember this offer until Aug 5 2027";
  assert.equal((await call("remember", { raw })).stored, true);
  assert.equal((await call("mark_complete", { node_ids, raw: "i finished both please mark it." })).stored, true);
  assert.equal(writes[0].raw, raw);
  assert.equal(writes[0].title, undefined);
  assert.deepEqual(writes[1].nodeIds, node_ids);
});

test("failed service messages hide database and filesystem details", async t => {
  const recall = () => { throw new Error("postgresql://tony:secret@example.invalid/brain at /Users/tony/private"); };
  const { call } = await connect(t, createFuzzyBrainServer({ recall }, { logError() {} }));
  const failure = await call("recall", { question: "private" }, "unavailable");
  assert.doesNotMatch(JSON.stringify(failure), /secret|Users|postgresql/i);
  assert.match(failure.error.message, /failed/i);
});
