import assert from "node:assert/strict";
import test from "node:test";
import { createHandler } from "../experiments/vercel-mcp/handler.mjs";

const token = "test-only";
const request = (method, params, authorization) => new Request("https://example.test/api/mcp", {
  method: "POST",
  headers: {
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
    ...(authorization ? { Authorization: authorization } : {}),
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
});

test("authentication happens before tool discovery or search", async () => {
  const handle = createHandler({ token, search: () => assert.fail("search was called") });
  for (const authorization of [undefined, "Bearer bad"]) {
    assert.equal((await handle(request("tools/list", {}, authorization))).status, 401);
  }
});

test("authenticated clients can discover and call the one read-only tool", async () => {
  const handle = createHandler({ token, search: input => ({ query: input.query }) });
  const call = async (method, params) =>
    (await handle(request(method, params, `Bearer ${token}`))).json();
  const listing = await call("tools/list", {});
  assert.deepEqual(listing.result.tools.map(tool => tool.name), ["search_archive"]);
  assert.equal(listing.result.tools[0].annotations.readOnlyHint, true);
  const result = await call("tools/call", { name: "search_archive", arguments: { query: "fixture" } });
  assert.deepEqual(result.result.structuredContent, { query: "fixture" });
});

test("a deployment with no configured token rejects every request", async () => {
  const handle = createHandler({ search: () => assert.fail("search was called") });
  assert.equal((await handle(request("tools/list", {}, "Bearer unexpected"))).status, 401);
});

test("backend errors do not expose connection details", async () => {
  const handle = createHandler({
    token,
    search() { throw new Error("private database details"); },
  });
  const response = await handle(request("tools/call", {
    name: "search_archive",
    arguments: { query: "fixture" },
  }, `Bearer ${token}`));
  const result = (await response.json()).result;
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "Archive search is unavailable.");
});
