import test from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { recall } from "../scripts/recall.mjs";
import { productionServices, residentPool } from "../scripts/fuzzy-brain-mcp.mjs";
import { LruCache, embedQueryCached } from "../scripts/lib/embeddings.mjs";

const id = "11111111-1111-4111-8111-111111111111";
const date = "2026-07-01T00:00:00.000Z";
const question = "what is the walnut desk restoration";
const vector = () => new Array(768).fill(0.1);

function ask(embedQuery, body = "one long afternoon of tidying produced it") {
  const row = { id, type: "story", title: "the walnut desk restoration", body, created_at: date,
    occurred_at: date, lane_score: 0.9, sim: 0.82, rare_hit: false };
  // Exercise vocabulary, fused lane and fallback statements without loading a model.
  const client = { async query(sql) {
    if (sql.includes("as total")) return { rows: [{ term: "walnut", total: 20, df: 1 }] };
    if (sql.includes(" as lane")) return { rows: [{ lane: "and:node", ...row }] };
    if (sql.includes(" as kind") || sql.includes(".edges")) return { rows: [] };
    return { rows: sql.includes(".nodes n") ? [row] : [] };
  } };
  return recall(question, { client, schema: "brain_dev", embedQuery });
}

test("resident recall returns the documented response and degrades safely without weights", async () => {
  const result = await ask(async () => vector());
  assert.deepEqual(Object.keys(result), ["question", "state", "degraded", "exhaustive", "note", "hits"]);
  assert.equal(result.question, question);
  assert.equal(result.state, "supported");
  assert.equal(result.note, "approved nodes matched; inspect their content before using them to answer");
  assert.equal(result.hits.length, 1);
  const [hit] = result.hits;
  assert.deepEqual(Object.keys(hit).sort(), [
    "body", "body_length", "body_truncated", "created_at", "edges", "layer", "match_strength", "node_id", "read", "score", "title", "type", "via_edge",
  ]);
  assert.equal(hit.node_id, id);
  assert.equal(hit.layer, "node");
  assert.equal(hit.match_strength, "strong");
  const missing = await ask(async () => { throw new Error("weights are missing"); });
  assert.match(missing.note, /vector lane unavailable; text lanes only/);
  assert.doesNotMatch(missing.note, /weights are missing/);
  assert.equal(missing.hits.length, 1);
});

test("node previews preserve whitespace, surrogate pairs and the full record link", async () => {
  for (const body of ["  exact whitespace  ", "x".repeat(699) + "\uD83D\uDE00tail"]) {
    const [hit] = (await ask(async () => null, body)).hits;
    assert.equal(hit.body_length, body.length);
    assert.equal(hit.body_truncated, body.length > 700);
    assert.equal(hit.body, body.length > 700 ? body.slice(0, 699) : body);
    assert.deepEqual(hit.read, { tool: "get_node", arguments: { id } });
  }
});

test("only CLI exit disposes the model and repeated questions reuse inference", async t => {
  const source = readFileSync(new URL("../scripts/recall.mjs", import.meta.url), "utf8");
  assert.equal(source.match(/disposeEmbeddingModel\(\)/g)?.length, 1);
  assert.match(source, /async function main\(\).*disposeEmbeddingModel\(\)/s);
  const cache = new LruCache(8), embedFn = t.mock.fn(async () => vector());
  for (let i = 0; i < 3; i++) await ask(text => embedQueryCached(text, { cache, embedFn }));
  assert.equal(embedFn.mock.callCount(), 1);
});

function setup(t) {
  const release = t.mock.fn(), logError = t.mock.fn();
  const client = Object.assign(new EventEmitter(), { query: async () => ({ rows: [], rowCount: 0 }), release });
  const backend = Object.assign(new EventEmitter(), {
    query: t.mock.fn(async () => ({ rows: [] })), connect: t.mock.fn(async () => client), end: t.mock.fn(),
  });
  const open = t.mock.fn(() => backend);
  const pool = residentPool({ open, logError });
  return { pool, client, backend, open, logError, release };
}

test("the pool opens lazily, returns failed reads and logs idle disconnects", async t => {
  const { pool, backend, open, logError, release } = setup(t);
  assert.equal(open.mock.callCount(), 0);
  const borrow = () => pool.withClient(async client => client);
  assert.equal(await borrow(), await borrow());
  assert.equal(open.mock.callCount(), 1);
  assert.equal(backend.connect.mock.callCount(), 2);
  assert.equal(release.mock.callCount(), 2);
  await assert.rejects(pool.withClient(async () => { throw new Error("missing node"); }), /missing node/);
  assert.equal(release.mock.callCount(), 3);
  assert.equal(await pool.withClient(async () => "answered"), "answered");
  assert.equal(release.mock.callCount(), 4);
  const error = new Error("connection terminated");
  backend.emit("error", error);
  assert.deepEqual(logError.mock.calls.map(call => call.arguments[0]), [error]);
  await pool.close();
  assert.equal(backend.end.mock.callCount(), 1);
});

test("read services use the pool for reminders and missing nodes", async t => {
  const { pool, backend } = setup(t);
  const services = productionServices({ pool });
  const reminders = await services.listReminders("2026-08-06T23:30:00Z");
  assert.equal(reminders.at, "2026-08-06T23:30:00.000Z");
  assert.deepEqual(reminders.overdue, []);
  await assert.rejects(services.getNode(id), /no node with id/);
  assert.equal(backend.connect.mock.callCount(), 2);
  await services.close();
  assert.equal(backend.end.mock.callCount(), 1);
});

test("heartbeat stops after a quiet half hour and restarts on new work", async t => {
  const timers = t.mock.timers;
  timers.enable({ apis: ["setInterval", "Date"], now: 0 });
  const { pool, backend } = setup(t);
  const count = () => backend.query.mock.callCount();
  await pool.withClient(async () => {});
  for (const expected of [1, 2]) {
    timers.tick(25_000);
    assert.equal(count(), expected);
  }
  timers.tick(31 * 60_000);
  const warm = count();
  timers.tick(60_000);
  assert.equal(count(), warm);
  await pool.withClient(async () => {});
  timers.tick(25_000);
  assert.equal(count(), warm + 1);
  await pool.close();
});

test("a failed or stalled write discards its connection exactly once", async t => {
  const { pool, client, release } = setup(t);
  await assert.rejects(pool.withClient(async connection => {
    connection.emit("error", new Error("lost socket"));
    throw new Error("lost rollback");
  }, { write: true }), /lost rollback/);
  await assert.rejects(pool.withClient(() => new Promise(() => {}), { write: true, timeout: 10 }), /timed out/);
  assert.deepEqual(release.mock.calls.map(call => call.arguments[0]), [true, true]);
  assert.equal(client.listenerCount("error"), 0);
  await pool.close();
});

test("a read with an unclosed transaction discards the connection",async t=>{
  const {pool,client,release}=setup(t);
  t.after(()=>pool.close());
  client.getTransactionStatus=()=>"E";
  await assert.rejects(pool.withClient(async()=>{throw new Error("rollback failed");}),/rollback failed/);
  assert.deepEqual(release.mock.calls[0].arguments,[true]);
});
