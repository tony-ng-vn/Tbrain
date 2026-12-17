import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readCompanionContext, runCompanionTurn } from "../lib/companion.ts";
import { readGraph } from "../lib/read-graph.ts";
import { transactionFixture } from "./helpers/tbrain-database.mjs";

const transaction = transactionFixture();

test("graph order, raw text, directed links and reasons survive a database read", async t => {
  const client = await transaction(t);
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
  await check(graph);
  graph.nodes[0].body = "An approved revision.";
  await client.query("update nodes set body=$1 where id=$2", [graph.nodes[0].body, graph.nodes[0].id]);
  await check(graph);
  // A rejected statement aborts the transaction, so check the constraint last.
  await assert.rejects(client.query("insert into edges(source,target,why) values($1,gen_random_uuid(),'Missing target')",
    [graph.nodes[0].id]), { code: "23503" });
});

test("companion reads bounded approved context again on resume", async t => {
  const client = await transaction(t);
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
  const client = await transaction(t);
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
  const client = await transaction(t);
  await client.query("set search_path to brain_dev, public");
  const { rows: [a,b] } = await client.query(
    "insert into nodes(type,title,raw) values('note','A','a'),('story','B','b') returning id");
  const reasons = ["Plain", "  cONtradicts : no", "  ".repeat(200) + "contradicts: yes",
    "contradicts:" + "\u00a0".repeat(250) + "ok", "contradicts:" + "\u00a0".repeat(250),
    "contradicts: wrong" + " ".repeat(500), "\ud83d\ude80".repeat(500)];
  for (const [index, why] of reasons.entries()) {
    await client.query("insert into edges(source,target,why,created_at) values($1,$2,$3,to_timestamp($4))",
      [a.id, index === 5 ? a.id : b.id, why, index]);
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
  const client = await transaction(t);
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

test("companion orders reasons by rank, date and id before looking up the eight title pairs", async t => {
  const client = await transaction(t);
  await client.query(`set search_path to brain_dev, public;
    insert into nodes(id,type,title,raw,body,created_at)
      select md5('n'||n)::uuid, 'note', 'Entry '||n, 'original', 'reading', timestamptz '2026-01-01' + n*interval '1 day'
      from generate_series(1,32) n;
    insert into edges(id,source,target,why,created_at)
      select lpad(n::text,32,'0')::uuid, md5('n'||n)::uuid, md5('n'||(n+1))::uuid,
        case when n<=6 then 'Willow '||n else 'Fallback '||n end,
        case when n in (5,6) then '2026-02-01' else '2026-01-01' end::date
      from generate_series(29,1,-1) n;
    insert into edges(id,source,target,why,created_at)
      select lpad(n::text,32,'0')::uuid, md5('n32')::uuid, md5('n'||n)::uuid, 'Latest '||n, '2026-03-01'
      from generate_series(32,30,-1) n;`);
  const sql = await readFile(new URL("../lib/read-context.sql", import.meta.url), "utf8");
  const [{ nodes, edges }] = (await client.query(sql, ["willow"])).rows;
  assert.deepEqual(nodes.map(n => n.title), ["Entry 32", "Entry 31"]);
  assert.deepEqual(edges.map(e => e.why), ["Willow 5", "Willow 6", "Willow 1", "Willow 2",
    "Willow 3", "Willow 4", "Latest 30", "Latest 31"]);
  for (const edge of edges) {
    const n = Number(edge.why.split(" ")[1]);
    assert.equal(edge.source_title, "Entry " + (n <= 6 ? n : 32));
    assert.equal(edge.target_title, "Entry " + (n <= 6 ? n + 1 : n));
    assert.deepEqual(Object.keys(edge).sort(), ["source", "source_title", "target", "target_title", "why"]);
  }
  const { rows } = await client.query("explain (analyze, format json) " + sql, ["willow"]);
  const branches = plan => [plan, ...(plan.Plans ?? []).flatMap(branches)];
  const limited = branches(rows[0]["QUERY PLAN"][0].Plan).find(plan =>
    plan["Node Type"] === "Limit" && plan["Actual Rows"] === 8);
  assert.ok(limited, "expected eight ranked links");
  const tables = branches(limited).map(plan => plan["Relation Name"]).filter(Boolean);
  assert.ok(tables.includes("edges"));
  assert.ok(!tables.includes("nodes"), "look up endpoint titles after limiting links");
});

test("append only a verified snapshot suffix and reset on changes by another writer", async t => {
  const { graphSnapshot } = await import("../lib/read-graph.ts");
  const { fetchGraphData } = await import("../lib/graph-client.ts");
  const client = await transaction(t);
  await client.query("set search_path to brain_dev, public");
  let latest, delta;
  const fetcher = async (_, { headers }) => {
    latest = await readGraph(client, true);
    const since = headers["X-Tbrain-Since"];
    const response = graphSnapshot(latest, since);
    delta = "from" in await response.clone().json();
    return response;
  };
  const initial = await fetchGraphData(fetcher);
  let sequence = 0;
  const insert = async title => (await client.query(
    "insert into nodes(type,title,body,raw,created_at) values ('story',$1,$1,$1,to_timestamp($2)) returning id", [title, ++sequence])).rows[0].id;
  const a = await insert('One ],"edges":[ \ud83d\ude80');
  const first = await fetchGraphData(fetcher, initial);
  assert.ok(delta);
  assert.deepEqual(first, JSON.parse(latest));
  const b = await insert("Two");
  await client.query("insert into edges(source,target,why) values ($1,$2,'A link')", [a,b]);
  // Drop the first reply and retry with the same base.
  await fetchGraphData(fetcher, first);
  const next = await fetchGraphData(fetcher, first);
  assert.ok(delta);
  assert.deepEqual(next, JSON.parse(latest));
  assert.equal(next.nodes[0], first.nodes[0]);
  await client.query("update nodes set body='Edited' where id=$1", [a]);
  await insert("Three");
  const edited = await fetchGraphData(fetcher, next);
  assert.equal(delta, false);
  assert.deepEqual(edited, JSON.parse(latest));
  assert.equal(await graphSnapshot(latest, '"unknown"').text(), latest);
  let calls = 0;
  const recovered = await fetchGraphData(async (...args) => ++calls === 1 ?
    Response.json({ from: "different", to: "next", nodes: [], edges: [] }) : fetcher(...args), edited);
  assert.deepEqual(recovered, edited);
  assert.equal(calls, 2);
});

test("unchanged graph reads return no JSON and visible changes invalidate the version", async t => {
  const { readGraphResponse } = await import("../lib/read-graph.ts");
  const client = await transaction(t);
  await client.query("set local search_path to brain_dev, public");
  const run = (tag = null, preview = true) => readGraphResponse(client, preview, tag, tag);
  const tag = (await run()).headers.get("etag");
  assert.ok(tag);
  const measured = { query: async (...args) => {
    const result = await client.query(...args);
    assert.equal(result.rows[0].graph, null);
    return result;
  } };
  assert.equal((await readGraphResponse(measured, true, tag, tag)).status, 304);
  assert.equal((await run(tag, false)).status, 200);
  await client.query("savepoint prior");
  const { rows: [a,b] } = await client.query(`insert into nodes(type,title,body,raw)
    values ('note','A','text','original'), ('note','B','body','original') returning id`);
  const delta = await (await run(tag)).json();
  assert.equal(delta.from, tag);
  assert.equal(delta.nodes.length, 2);
  assert.equal((await run(delta.to)).status, 304);
  await client.query("update nodes set body='edit' where id=$1", [a.id]);
  const edited = await run(delta.to);
  assert.equal(edited.status, 200);
  const next = edited.headers.get("etag");
  assert.ok(next);
  await client.query("insert into edges(source,target,why) values($1,$2,'Synthetic reason.')", [a.id,b.id]);
  assert.equal((await run(next)).status, 200);
  await client.query("rollback to prior");
  assert.equal((await run(tag)).status, 304);
});

test("a one-sided append never inspects the unchanged graph array", async () => {
  const { reuseGraph } = await import("../lib/graph-client.ts");
  const stable = [{ get id() { assert.fail("revisited an unchanged graph item"); } }];
  for (const field of ["nodes", "edges"]) {
    const before = { nodes: [], edges: [], [field]: stable };
    const next = { nodes: [{ id: "new" }], edges: [{ id: "new" }], [field]: stable };
    assert.equal(reuseGraph(before, next)[field], stable);
  }
});
