import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { closeStoryWriter } from "../lib/read-graph.ts";
import test from "node:test";
import { createTbrainTestDatabase } from "./helpers/tbrain-database.mjs";

test("POST saves the exact story, derived deadline and ordered approved edges atomically", async t => {
  const { client, url, close } = await createTbrainTestDatabase();
  const isolated = new URL(url);
  isolated.searchParams.set("options", "-csearch_path=brain_dev,public -ctimezone=America/Los_Angeles");
  const rust = process.env.TBRAIN_STORY_WRITER === "rust";
  process.env.DATABASE_URL = isolated.href;
  const aliases = registerHooks({ resolve(id, context, next) {
    return next(id.startsWith("@/") ? new URL("../" + id.slice(2) + ".ts", import.meta.url).href : id, context);
  } });
  const { POST } = await import("../app/api/nodes/route.ts");
  const { pool } = await import("../lib/db.ts");
  aliases.deregister();
  t.after(async () => { await closeStoryWriter(); await pool.end(); await close(); });
  const post = async (body, status = 201) => {
    const response = await POST(new Request("http://localhost/api/nodes", { method: "POST", body: JSON.stringify(body) }));
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
  const raw = "  Keep my typoo\r\nOffer valid until Aug 5 2097.\t ";
  const body = "  Approved readable.\n";
  for (const backend of rust ? ["node", "rust"] : ["node"]) {
    process.env.TBRAIN_STORY_WRITER = backend;
    const calls = t.mock.method(pool, "query");
    const first = await post({ title: "First", raw: "Original" });
    assert.equal(first.node.body, "Original");
    assert.equal(first.node.due_at, null);
    assert.deepEqual(first.edges, []);
    const targetId = first.node.id;
    const second = await post({ title: "Second", raw: "Next", connections: [{ targetId, why: "Earlier" }] });
    const why = '  "a,b" \\ \u00e9\n';
    const connections = [targetId, second.node.id, targetId].map(targetId => ({ targetId, why }));
    const payload = { type: "story", title: "Third", body, raw, connections };
    const start = performance.now();
    const { node, edges } = await post(payload);
    t.diagnostic(backend + " POST through response " + (performance.now() - start).toFixed(2) + " ms");
    assert.equal(node.raw, raw);
    assert.equal(node.body, body);
    assert.equal(node.due_at, "2097-08-06T06:59:59.999Z");
    assert.equal(new Date(node.created_at).toISOString(), node.created_at);
    assert.deepEqual(edges.map(e => ({ targetId: e.target, why: e.why })), connections);
    assert.ok(edges.every(e => e.source === node.id && e.created_at === node.created_at));
    assert.equal(new Set(edges.map(e => e.id)).size, 3);
    const refreshed = await client.query("select id from brain_dev.edges where source=$1 order by created_at,id", [node.id]);
    assert.deepEqual(refreshed.rows.map(e => e.id), edges.map(e => e.id));
    assert.equal(calls.mock.callCount(), backend === "node" ? 3 : 0);
    calls.mock.restore();
    const { rows } = await client.query(`select n.raw,n.body,e.raw as original,e.origin,e.value_at from brain_dev.nodes n
      join brain_dev.node_temporal_events e on n.id=e.node_id where n.id=$1`, [node.id]);
    assert.deepEqual(rows, [{ raw, body, original: raw, origin: "derived", value_at: new Date(node.due_at) }]);
    const counts = async () => (await client.query(`select (select count(*) from brain_dev.nodes) n,
      (select count(*) from brain_dev.edges) e,(select count(*) from brain_dev.node_temporal_events) d`)).rows;
    const before = await counts();
    for (const invalid of [{ targetId: randomUUID(), why }, { targetId: "secret", why }, { targetId, why: " " }]) {
      const failure = await post({ ...payload, connections: [...connections, invalid] }, 400);
      assert.doesNotMatch(failure.error, /secret|typoo|constraint|23503/);
    }
    assert.deepEqual(await counts(), before);
    if (backend === "rust") {
      const titles = ["queued one", "queued two", "queued three"];
      const queued = await Promise.all(titles.map(title => post({ title, raw })));
      assert.deepEqual(queued.map(r => r.node.title), titles);
      const saved = await counts();
      const writer = await client.query(`select pid from pg_stat_activity
        where datname=current_database() and application_name='tbrain-graph'`);
      assert.equal(writer.rowCount, 1, "keep one dedicated writer connection");
      await client.query("select pg_terminate_backend($1, 2000)", [writer.rows[0].pid]);
      // A stale connection must fail this save without a transparent retry.
      assert.deepEqual(await post(payload, 503), { error: "could not save the node" });
      assert.deepEqual(await counts(), saved);
      // A live Node pool must never replay an unsuccessful Rust write.
      process.env.DATABASE_URL = "postgresql://invalid:secret@127.0.0.1:1/unavailable";
      assert.deepEqual(await post(payload, 503), { error: "could not save the node" });
      assert.deepEqual(await counts(), saved);
    }
  }
});
