import test from "node:test";
import assert from "node:assert/strict";
import { loadEnvLocal } from "./helpers/local-env.mjs";
import { schemaTests } from "./helpers/schema-tests.mjs";

loadEnvLocal();

test("database schema and constraints", async t => {
  const { sql, reject, transaction } = await schemaTests(t);
  const [tables] = await sql("select to_regnamespace('brain_dev') as sandbox, to_regclass('brain_dev.node_temporal_events') as events");
  assert.deepEqual(tables, { sandbox: "brain_dev", events: "brain_dev.node_temporal_events" });

  await transaction("nodes, edges and talk recaps require nonblank text", async () => {
    const [a, b] = await sql(`insert into brain_dev.nodes(type,title,body,raw)
      values ('story','a','body a','raw a'), ('lesson','b','body b','raw b') returning id,raw`);
    assert.equal(a.raw, "raw a");
    const edge = "insert into brain_dev.edges(source,target,why) values ($1,$2,$3) returning why";
    assert.deepEqual(await sql(edge, a.id, b.id, "a taught b"), [{ why: "a taught b" }]);
    await reject(edge, [a.id, b.id, "   "]);
    await reject("insert into brain_dev.nodes(type,title,raw) values ('story','test','  ')");
    const talk = "insert into brain_dev.talks(recap) values ($1) returning recap";
    assert.deepEqual(await sql(talk, "open question"), [{ recap: "open question" }]);
    await reject(talk, ["  "]);
  });

  await transaction("temporal history preserves deadlines and completion times with sandbox cleanup", async () => {
    const [{ id }] = await sql("insert into brain_dev.nodes(type,title,raw) values ('goal','test','by Friday') returning id");
    const events = "brain_dev.node_temporal_events";
    const state = async () => (await sql("select * from brain_dev.node_temporal_state where node_id=$1", id))[0];
    const due = "2027-08-06T06:59:59.999Z", completed = "2026-08-06T23:08:16.000Z";
    await sql(`insert into ${events}(node_id,event_type,value_at,raw,origin) values ($1,'deadline_set',$2,'by Friday','derived')`, id, due);
    const active = await state();
    assert.equal(active.status, "active");
    assert.equal(active.due_at.toISOString(), due);
    await sql(`insert into ${events}(node_id,event_type,occurred_at,raw,origin) values ($1,'completed',$2,'finished','explicit')`, id, completed);
    const done = await state();
    assert.equal(done.status, "completed");
    assert.equal(done.status_changed_at.toISOString(), completed);
    await sql(`delete from ${events} where node_id=$1`, id);
    assert.deepEqual(await sql(`select id from ${events} where node_id=$1`, id), []);
    await reject(`insert into ${events}(node_id,event_type,raw,origin) values ($1,'deadline_set','missing','derived')`, [id]);
  });

  await t.test("public temporal history has an enabled append-only trigger", async () => {
    const triggers = await sql(`select tgenabled, pg_get_triggerdef(oid) as definition from pg_trigger
      where tgrelid='public.node_temporal_events'::regclass and tgname='node_temporal_events_append_only' and not tgisinternal`);
    assert.equal(triggers.length, 1);
    assert.equal(triggers[0].tgenabled, "O");
    assert.match(triggers[0].definition, /before delete or update|before update or delete/i);
  });
});
