import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readCompanionContext, runCompanionTurn } from "../lib/companion.ts";
import { readGraph, closeGraphReader, readRustContext } from "../lib/read-graph.ts";
import { createTbrainTestDatabase } from "./helpers/tbrain-database.mjs";

test("graph order, raw text, directed links and reasons survive a database read", async t => {
  const { client, url, close } = await createTbrainTestDatabase();
  t.after(async () => { await closeGraphReader(); await close(); });
  await client.query("set search_path to brain_dev, public");
  await client.query("set time zone 'America/Los_Angeles'");
  const graph = JSON.parse(await readFile(new URL("fixtures/graph.json", import.meta.url)));
  const rustUrl = new URL(url);
  rustUrl.searchParams.set("options", "-csearch_path=brain_dev,public");
  async function backend() {
    const { rows } = await client.query(`select pid from pg_stat_activity
      where datname=current_database() and application_name='tbrain-graph'`);
    assert.equal(rows.length, 1, "one persistent graph connection");
    return rows[0].pid;
  }
  async function check(expected) {
    const node = await readGraph(client, { TBRAIN_GRAPH_READER: "node" });
    assert.deepEqual(JSON.parse(node), expected);
    if (process.env.TBRAIN_GRAPH_READER === "rust") {
      const rust = await readGraph(null, {
        TBRAIN_GRAPH_READER: "rust",
        DATABASE_URL: rustUrl.href,
      });
      assert.equal(rust, node, "both implementations must emit identical bytes");
    }
  }
  await check({ nodes: [], edges: [] });
  const pid = process.env.TBRAIN_GRAPH_READER === "rust" ? await backend() : null;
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
  if (pid) {
    assert.equal(await backend(), pid);
    await client.query(`select pg_terminate_backend(pid, 5000) from pg_stat_activity
      where pid=$1 and datname=current_database() and application_name='tbrain-graph'`, [pid]);
  }
  graph.nodes[0].body = "An approved revision.";
  await client.query("update nodes set body=$1 where id=$2", [graph.nodes[0].body, graph.nodes[0].id]);
  await check(graph);
  if (pid) assert.notEqual(await backend(), pid);
});

test("companion reads bounded approved context again on resume", async t => {
  const { client, url, close } = await createTbrainTestDatabase();
  t.after(async () => { await closeGraphReader(); await close(); });
  const target = new URL(url);
  target.searchParams.set("options", "-csearch_path=brain_dev,public");
  const env = { DATABASE_URL: target.href, TBRAIN_GRAPH_READER: "rust" };
  await client.query(`set search_path to brain_dev, public;
    insert into nodes(type,title,raw,body,created_at)
    select 'story','Pier '||n,repeat('water ',500),case when n=1 then 'manta before' else 'bird' end,
      now()+n*interval '1 day' from generate_series(1,60) n;
    insert into edges(source,target,why)
    select a.id,b.id,'Approved reason' from nodes a, nodes b where a.title='Pier 1' and b.id<>a.id`);
  const sent = [], expected = [];
  const deps = {
    context: async text => {
      const node = await readCompanionContext(client, text);
      expected.push(node);
      if (process.env.TBRAIN_GRAPH_READER !== "rust") return node;
      return readCompanionContext(null, text, query => readRustContext(query, env));
    },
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
  assert.deepEqual(sent, expected);
});
