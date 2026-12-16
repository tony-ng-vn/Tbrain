import assert from "node:assert/strict";
import test from "node:test";
import { createTbrainTestDatabase } from "./helpers/tbrain-database.mjs";
import { insertConnections } from "../lib/insert-connections.ts";

test("story connections use one ordered statement and reject a broken batch atomically", async t => {
  const db = await createTbrainTestDatabase();
  t.after(() => db.close());
  const client = db.client;
  await client.query("set search_path to brain_dev,public");
  const { rows: [a, b, c] } = await client.query(
    "insert into nodes(type,title,raw) select '', x, x from unnest(array['a','b','c']) x returning id");
  const calls = t.mock.method(client, "query");
  assert.deepEqual(await insertConnections(client, a.id, []), []);
  assert.equal(calls.mock.callCount(), 0);
  const batch = [c,b,c].map(({id}, i) => ({targetId:id, why:'"a,b" \\ ' + i}));
  await insertConnections(client, a.id, batch.slice(0, 1));
  assert.match(calls.mock.calls[0].arguments[0], /^insert into edges/i);
  calls.mock.resetCalls();
  const saved = await insertConnections(client, a.id, batch);
  assert.equal(calls.mock.callCount(), 1);
  assert.deepEqual(saved.map(({target, why}) => ({targetId:target, why})), batch);
  await assert.rejects(insertConnections(client, a.id, [...batch, {targetId:b.id, why:" "}]), {code:"23514"});
  assert.equal((await client.query("select * from edges")).rowCount, 4);
});
