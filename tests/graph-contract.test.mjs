import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readCompanionContext, runCompanionTurn } from "../lib/companion.ts";
import { readGraph } from "../lib/read-graph.ts";
import { createTbrainTestDatabase } from "./helpers/tbrain-database.mjs";

test("graph order, raw text, directed links and reasons survive a database read", async t => {
  const { client, close } = await createTbrainTestDatabase();
  t.after(close);
  await client.query("set search_path to brain_dev, public");
  await client.query("set time zone 'America/Los_Angeles'");
  const graph = JSON.parse(await readFile(new URL("fixtures/graph.json", import.meta.url)));
  async function check(expected) {
    assert.deepEqual(JSON.parse(await readGraph(client)), expected);
  }
  await check({ nodes: [], edges: [] });
  // Insert ties backwards so accidental heap ordering cannot pass.
  for (const row of [...graph.nodes].reverse()) {
    await client.query("insert into nodes(id,type,title,body,raw,created_at) values($1,$2,$3,$4,$5,$6)",
      [row.id, row.type, row.title, row.body, row.raw, row.created_at]);
  }
  for (const row of [...graph.edges].reverse()) {
    await client.query("insert into edges(id,source,target,why,created_at) values($1,$2,$3,$4,$5)",
      [row.id, row.source, row.target, row.why, row.created_at]);
  }
  await assert.rejects(client.query("insert into edges(source,target,why) values($1,gen_random_uuid(),'Missing target')",
    [graph.nodes[0].id]), { code: "23503" });
  await check(graph);
  graph.nodes[0].body = "An approved revision.";
  await client.query("update nodes set body=$1 where id=$2", [graph.nodes[0].body, graph.nodes[0].id]);
  await check(graph);
});

test("companion reads bounded approved context again on resume", async t => {
  const { client, close } = await createTbrainTestDatabase();
  t.after(close);
  await client.query(`set search_path to brain_dev, public;
    insert into nodes(type,title,raw,body,created_at)
    select 'story','Pier '||n,repeat('water ',500),case when n=1 then 'manta before' else 'bird' end,
      now()+n*interval '1 day' from generate_series(1,60) n;
    insert into edges(source,target,why)
    select a.id,b.id,'Approved reason' from nodes a, nodes b where a.title='Pier 1' and b.id<>a.id`);
  const sent = [];
  const deps = {
    context: text => readCompanionContext(client, text),
    execFn: async (_, args) => {
      sent.push(JSON.parse(args.at(-1)).reference);
      return { stdout: '{"result":"ok"}' };
    },
  };
  const first = await runCompanionTurn({ message: "manta" }, deps);
  assert.ok(first.ok);
  assert.match(sent[0], /manta before/);
  assert.match(sent[0], /Pier 60/);
  assert.equal(sent[0].match(/Approved reason/g)?.length, 8);
  assert.ok(sent[0].length < 20000);
  await client.query("update nodes set body='manta after' where title='Pier 1'");
  await client.query("update edges set why='Revised reason' where why='Approved reason'");
  const second = await runCompanionTurn({ message: "and now?", sessionId: first.sessionId }, deps);
  assert.ok(second.ok);
  assert.match(sent[1], /manta after/);
  assert.match(sent[1], /Revised reason/);
  assert.doesNotMatch(sent[1], /manta before|Approved reason/);
});

test("preview snapshots omit raw text and refresh even for edits beyond the preview", async t => {
  const { readGraphDetail } = await import("../lib/read-graph.ts");
  const { client, close } = await createTbrainTestDatabase();
  t.after(close);
  await client.query("set search_path to brain_dev, public");
  const body = "first line\n" + "\ud83d\ude80".repeat(200) + " hidden";
  const raw = "  H\u00e0 N\u1ed9i\r\nraw\t ";
  const { rows: [{ id }] } = await client.query(
    "insert into nodes(type, title, body, raw) values('story','Pier',$1,$2) returning id", [body, raw]);
  const snapshot = async () => JSON.parse(await readGraph(client, true));
  const before = (await snapshot()).nodes[0];
  assert.equal("raw" in before, false);
  assert.equal(before.body, [...body].slice(0, 121).join(""));
  assert.ok(before.revision);
  assert.deepEqual(await readGraphDetail(client, "node", id), { id, body, raw, revision: before.revision });
  assert.equal(await readGraphDetail(client, "node", "00000000-0000-0000-0000-000000000000"), null);
  await client.query("update nodes set body = body || ' approved' where id=$1", [id]);
  const after = (await snapshot()).nodes[0];
  assert.equal(before.body, after.body);
  assert.notEqual(before.revision, after.revision);
  assert.deepEqual(await readGraphDetail(client, "node", id), {
    id, raw, body: body + " approved", revision: after.revision,
  });
});

test("preview pages retain late contradictions while long reasons load separately", async t => {
  const { readGraphDetail } = await import("../lib/read-graph.ts");
  const { indexConnections } = await import("../lib/graph-client.ts");
  const { client, close } = await createTbrainTestDatabase();
  t.after(close);
  await client.query("set search_path to brain_dev, public");
  const { rows: [a,b] } = await client.query(
    "insert into nodes(type,title,raw) values('note','A','a'),('story','B','b') returning id");
  const reasons = ["Plain", "  cONtradicts : no", "  ".repeat(200) + "contradicts: yes",
    "contradicts:" + "\u00a0".repeat(250) + "ok", "contradicts:" + "\u00a0".repeat(250),
    "contradicts: wrong" + " ".repeat(500), "\ud83d\ude80".repeat(500)];
  for (const [index, why] of reasons.entries()) {
    await client.query("insert into edges(source,target,why) values($1,$2,$3)", [a.id, index === 5 ? a.id : b.id, why]);
  }
  const preview = JSON.parse(await readGraph(client, true));
  const full = JSON.parse(await readGraph(client));
  assert.deepEqual(preview.edges.map(e => e.id), full.edges.map(e => e.id));
  for (const graph of [preview, full]) {
    const page = indexConnections(graph.nodes, graph.edges).page(a.id, 0, true);
    assert.deepEqual(page.items.map(i => i.edge.id), full.edges.slice(1,4).map(e => e.id));
  }
  for (let i = 0; i < reasons.length; i++) {
    const { id, revision, why } = preview.edges[i];
    const expected = full.edges[i].why;
    assert.equal(why, [...expected].slice(0,240).join(""));
    if (!revision) assert.equal(why, expected);
    else assert.deepEqual(await readGraphDetail(client, "edge", id), { id, revision, why: expected });
  }
  const { id, why, revision } = preview.edges.at(-1);
  await client.query("update edges set why = why || ' more' where id=$1", [id]);
  const updated = JSON.parse(await readGraph(client, true)).edges.at(-1);
  assert.equal(updated.why, why);
  assert.notEqual(updated.revision, revision);
});

test("a small graph needs no detail request for already visible text or complete reasons", async t => {
  const { client, close } = await createTbrainTestDatabase();
  t.after(close);
  await client.query("set search_path to brain_dev, public");
  const { rows: [{ id }] } = await client.query(
    "insert into nodes(type,title,raw,body) values('note','A','  exact  ','  exact  ') returning id");
  await client.query("insert into edges(source,target,why) values($1,$1,'A short reason')", [id]);
  const snapshot = JSON.parse(await readGraph(client, true));
  assert.deepEqual(snapshot.edges, JSON.parse(await readGraph(client)).edges);
  assert.equal(snapshot.nodes[0].raw, "  exact  ");
  assert.equal(snapshot.nodes[0].revision, undefined);
  await client.query("update nodes set body='exact' where id=$1", [id]);
  const revised = JSON.parse(await readGraph(client, true)).nodes[0];
  assert.equal(revised.raw, undefined);
  assert.ok(revised.revision);
});
