import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createTbrainTestDatabase } from "./helpers/tbrain-database.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
import { importTransfer } from "../scripts/lib/tbrain-store.mjs";
import { indexStatus } from "../scripts/lib/index-status.mjs";
import { WEIGHTS_DTYPE } from "../scripts/lib/embeddings.mjs";
import * as sweep from "../scripts/embed-sweep.mjs";

test("global index repair shares its row budget between nodes and archived passages", async t => {
  const database = await createTbrainTestDatabase();
  t.after(() => database.close());
  const { client } = database;
  for (const scenario of [
    { evidence: 6, nodes: 6, limit: 4, expected: { evidence: 2, nodes: 2 } },
    { evidence: 6, nodes: 1, limit: 4, expected: { evidence: 3, nodes: 1 } },
    { evidence: 1, nodes: 6, limit: 4, expected: { evidence: 1, nodes: 3 } },
    { evidence: 6, nodes: 6, limit: 1, expected: { evidence: 0, nodes: 1 } },
    { evidence: 2, nodes: 2, limit: null, expected: { evidence: 2, nodes: 2 } },
  ]) {
    await t.test(JSON.stringify(scenario), async t => {
      await client.query("begin");
      t.after(() => client.query("rollback"));
      const source = randomUUID(), episode = randomUUID();
      await client.query("insert into brain_dev.sources(id,kind,label) values($1,'index_test','Budget test')", [source]);
      await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'Synthetic passage')", [episode, source]);
      await client.query(`insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset)
        select $1, 'Synthetic text ' || i, i * 20, i * 20 + 16 from generate_series(0, $2::int - 1) i`, [episode, scenario.evidence]);
      await client.query(`insert into brain_dev.nodes(type,title,raw,body)
        select 'note', 'Saved node', 'Original words', 'Original words' from generate_series(1, $1::int)`, [scenario.nodes]);
      let embedded = 0;
      const embed = async texts => { embedded += texts.length; return texts.map(() => [1, ...Array(767).fill(0)]); };
      const result = await sweep.runEmbeddingSweep(client, { schema: "brain_dev", limit: scenario.limit, embed });
      assert.deepEqual(result, scenario.expected);
      assert.equal(embedded, result.evidence + result.nodes);
      if (scenario.limit !== null) assert.ok(embedded <= scenario.limit);
      const status = await indexStatus(client, "brain_dev");
      assert.equal(status.nodes.pending, scenario.nodes - result.nodes);
      assert.equal(status.evidence.pending, scenario.evidence - result.evidence);
    });
  }
});

test("a bounded index repair touches only missing vectors in the requested archive", async t => {
  const database = await createTbrainTestDatabase();
  t.after(() => database.close());
  const client = database.client;
  const source = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'index_test','Index test')", [source]);
  const opts = { authorized: true, allowedSourceIds: [source] };
  const first = await importTransfer(client, "brain_dev", fixture({ source_id: source }), opts);
  const other = await importTransfer(client, "brain_dev", fixture({ source_id: source, source_key: "other" }), opts);
  await client.query("insert into brain_dev.nodes(type,title,raw,body) values('note','Pending node','Same raw','Same raw')");
  const sourceBefore = await client.query("select id,quote,speaker from brain_dev.evidence order by id");
  let embedded = 0;
  const embed = async texts => { embedded += texts.length; return texts.map(() => [1, ...Array(767).fill(0)]); };
  const config = { schema: "brain_dev", scope: { receipt_id: first.id }, limit: 1, embed };
  assert.deepEqual(await sweep.runEmbeddingSweep(client, config), { evidence: 1, nodes: 0 });
  assert.equal((await indexStatus(client, "brain_dev", config.scope)).evidence.pending, 1);
  assert.deepEqual(await sweep.runEmbeddingSweep(client, config), { evidence: 1, nodes: 0 });
  assert.deepEqual(await sweep.runEmbeddingSweep(client, config), { evidence: 0, nodes: 0 });
  assert.equal(embedded, 2);
  assert.equal((await indexStatus(client, "brain_dev", { receipt_id: other.id })).evidence.pending, 2);
  assert.equal((await indexStatus(client, "brain_dev")).nodes.pending, 1);
  assert.deepEqual((await client.query("select id,quote,speaker from brain_dev.evidence order by id")).rows, sourceBefore.rows);
  assert.deepEqual(await sweep.runEmbeddingSweep(client, { ...config, scope: { source_id: source }, limit: 3 }), { evidence: 2, nodes: 0 });
  assert.deepEqual(await sweep.runEmbeddingSweep(client, { ...config, scope: {}, limit: 1 }), { evidence: 0, nodes: 1 });
});

test("index repair validates scope and row bounds before database work", async () => {
  assert.deepEqual(sweep.parseSweepArgs(["--receipt-id", "11111111-1111-4111-8111-111111111111", "--limit", "4"]), {
    scope: { receipt_id: "11111111-1111-4111-8111-111111111111" }, limit: 4,
  });
  for (const args of [["--limt", "4"], ["--limit"], ["--limit", "0"], ["--limit", "-1"], ["--limit", "1.2"], ["--limit", "2", "--limit", "3"], ["--source-id", "bad"], ["--source-id", randomUUID(), "--receipt-id", randomUUID()]]) {
    assert.throws(() => sweep.parseSweepArgs(args), { code: "invalid" });
  }
  const client = { query() { throw new Error("database must not run"); } };
  await assert.rejects(sweep.runEmbeddingSweep(client, { schema: "brain_dev", limit: 0 }), { code: "invalid" });
});

test("an indexing time allowance spans both layers and commits a partial page before stopping", async t => {
  const database = await createTbrainTestDatabase();
  t.after(() => database.close());
  const client = database.client;
  const source = randomUUID(), episode = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'index_test','Timed sweep')", [source]);
  await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'Original text')", [episode, source]);
  for (let i = 0; i < 5; i++) await client.query("insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset) values($1,$2,$3,$4)", [episode, `Passage ${i}`, i * 20, i * 20 + 9]);
  for (let i = 0; i < 2; i++) await client.query("insert into brain_dev.nodes(type,title,raw,body) values('note','Original node','Original words','Original words')");
  const before = (await client.query("select id,quote,start_offset,end_offset from brain_dev.evidence order by id")).rows;
  let clock = 0, calls = 0;
  const embed = async texts => { calls++; clock += 10; return texts.map(() => [1, ...Array(767).fill(0)]); };
  const result = await sweep.runEmbeddingSweep(client, { schema: "brain_dev", limit: 6, maxDurationMs: 25, now: () => clock, embed });
  assert.deepEqual(result, { nodes: 2, evidence: 1, time_limit_reached: true });
  assert.equal(calls, 3);
  assert.equal((await indexStatus(client, "brain_dev")).evidence.pending, 4);
  assert.equal((await indexStatus(client, "brain_dev")).nodes.pending, 0);
  assert.deepEqual((await client.query("select id,quote,start_offset,end_offset from brain_dev.evidence order by id")).rows, before);
  clock = 0;
  const resumed = await sweep.runEmbeddingSweep(client, { schema: "brain_dev", limit: 6, maxDurationMs: 100, now: () => clock, embed });
  assert.deepEqual(resumed, { nodes: 0, evidence: 4, time_limit_reached: false });
  assert.equal(calls, 7, "resume must not recompute committed vectors");
});

test("an elapsed time allowance starts no model work and the row cap still applies", async t => {
  const database = await createTbrainTestDatabase();
  t.after(() => database.close());
  const client = database.client;
  await client.query("insert into brain_dev.nodes(type,title,raw,body) values('note','Original node','Original words','Original words')");
  let clock = 0, embedded = 0;
  const delayed = { query: async (...args) => { const result = await client.query(...args); clock += 50; return result; } };
  const embed = async texts => { embedded++; return texts.map(() => [1, ...Array(767).fill(0)]); };
  assert.deepEqual(await sweep.runEmbeddingSweep(delayed, { schema: "brain_dev", limit: 4, maxDurationMs: 25, now: () => clock, embed }), {
    nodes: 0, evidence: 0, time_limit_reached: true,
  });
  assert.equal(embedded, 0);
  assert.equal((await indexStatus(client, "brain_dev")).nodes.pending, 1);
  assert.deepEqual(await sweep.runEmbeddingSweep(client, { schema: "brain_dev", limit: 1, maxDurationMs: 100, now: () => clock, embed }), {
    nodes: 1, evidence: 0, time_limit_reached: false,
  });
  assert.equal(embedded, 1);
});

test("indexing time arguments reject invalid allowances before reading the database", async () => {
  assert.deepEqual(sweep.parseSweepArgs(["--limit", "256", "--max-seconds", "30"]), { scope: {}, limit: 256, maxDurationMs: 30000 });
  const client = { query() { assert.fail("invalid time allowance must not read the database"); } };
  for (const maxDurationMs of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(sweep.runEmbeddingSweep(client, { maxDurationMs }), { code: "invalid" });
  }
  for (const args of [["--max-seconds"], ["--max-seconds", "0"], ["--max-seconds", "-1"], ["--max-seconds", "1.5"], ["--max-seconds", "Infinity"], ["--max-seconds", "1", "--max-seconds", "2"]]) {
    assert.throws(() => sweep.parseSweepArgs(args), { code: "invalid" });
  }
});

test("short passages batch within an episode and resume without stale writes", async t => {
  const { client, close } = await createTbrainTestDatabase();
  t.after(close);
  const source = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'index_test','Short batch')", [source]);
  for (const lengths of [[2, 3, 4, 5, 6, 129, 400], [7, 8]]) {
    const episode = randomUUID();
    await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'Fixture')", [episode, source]);
    await client.query(`insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset)
      select $1, repeat('x', n), n*500, n*500+n from unnest($2::int[]) n`, [episode, lengths]);
  }
  let clock = 0;
  const calls = [];
  const embed = async texts => {
    calls.push(texts.map(s => s.length));
    if (calls.length === 1) {
      await client.query("update brain_dev.evidence set sender_deleted_at=now() where quote='xx'");
      clock += 1000;
    }
    return texts.map(s => [s.length, ...Array(767).fill(0)]);
  };
  const options = { schema: "brain_dev", scope: { source_id: source }, embed };
  const partial = await sweep.runEmbeddingSweep(client, { ...options, maxDurationMs: 500, now: () => clock });
  const single = WEIGHTS_DTYPE === "q8";
  assert.deepEqual(calls, single ? [[2]] : [[2, 3, 4, 5]]);
  assert.deepEqual(partial, { evidence: single ? 0 : 3, nodes: 0, time_limit_reached: true });
  assert.equal((await client.query("select embedding from brain_dev.evidence where quote='xx'")).rows[0].embedding, null);
  assert.equal((await sweep.runEmbeddingSweep(client, options)).evidence, single ? 9 : 6);
  assert.deepEqual(calls.slice(1), single ? [2, 3, 4, 5, 6, 7, 8, 129, 400].map(n => [n]) : [[2, 6], [7, 8], [129], [400]]);
  assert.equal((await client.query("select * from brain_dev.evidence where (embedding::real[])[1] is distinct from length(quote)")).rowCount, 0);
});

test("only identical passages in one episode and sweep page reuse inference", async t => {
  const { client, close } = await createTbrainTestDatabase();
  t.after(close);
  const source = randomUUID(), other = randomUUID();
  const copies = async (id, key) => {
    const messages = [...Array(8).fill("Repeat me"), "Repeat Me", "Repeat me "].map((text, i) =>
      ({ id: String(i), role: "user", speaker: null, text, at: null, fidelity: "verbatim" }));
    return importTransfer(client, "brain_dev", fixture({ source_id: id, source_key: key, messages }),
      { authorized: true, allowedSourceIds: [id] });
  };
  for (const id of [source, other]) {
    await client.query("insert into brain_dev.sources(id,kind,label) values($1,'index_test',$2)", [id, id]);
  }
  await copies(source, "one");
  await copies(source, "two");
  await copies(other, "other");
  const calls = [];
  const embed = async texts => texts.map(text => [calls.push(text), ...Array(767).fill(0)]);
  const repair = source_id => sweep.runEmbeddingSweep(client, { schema: "brain_dev", scope: { source_id }, embed });
  assert.deepEqual(await repair(source), { evidence: 20, nodes: 0 });
  assert.deepEqual(calls.sort(), ["Repeat Me", "Repeat Me", "Repeat me", "Repeat me", "Repeat me ", "Repeat me "]);
  assert.deepEqual(await repair(other), { evidence: 10, nodes: 0 });
  assert.equal(calls.length, 9);
  const { rows } = await client.query(`select quote, count(distinct (embedding::real[])[1])::int as variants
    from brain_dev.evidence group by quote`);
  assert.equal(rows.length, 3);
  for (const row of rows) assert.equal(row.variants, 3, row.quote);
});

test("the first batch survives an interrupted page and is skipped on resume", async t => {
  const { client, close } = await createTbrainTestDatabase();
  t.after(close);
  const source_id = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'index_test','Checkpoint')", [source_id]);
  const { rows: [episode] } = await client.query("insert into brain_dev.episodes(source_id,raw) values($1,'Original') returning id", [source_id]);
  await client.query(`insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset)
    select $1, repeat('x',n), n*100, n*100+n from generate_series(1,12) n`, [episode.id]);
  const options = { schema: "brain_dev", scope: { source_id } };
  const vector = () => [1, ...Array(767).fill(0)];
  let first;
  await assert.rejects(sweep.runEmbeddingSweep(client, { ...options, embed: async texts => {
    if (first) throw new Error("interrupted");
    first = texts;
    return texts.map(vector);
  } }), /interrupted/);
  const status = await indexStatus(client, options.schema, options.scope);
  assert.equal(status.evidence.indexed, first.length);
  const resumed = await sweep.runEmbeddingSweep(client, { ...options, embed: async texts => {
    assert.ok(texts.every(text => !first.includes(text)));
    return texts.map(vector);
  } });
  assert.equal(resumed.evidence, 12 - first.length);
});

test("duplicate rows leave room for distinct inputs in a bounded inference batch", async t => {
  const { client, close } = await createTbrainTestDatabase();
  t.after(close);
  const { rows: [{ id: source_id }] } = await client.query(
    "insert into brain_dev.sources(kind,label) values('test','Packed inputs') returning id");
  const { rows: [{ id: episode }] } = await client.query(
    "insert into brain_dev.episodes(source_id,raw) values($1,'Example') returning id", [source_id]);
  const quotes = ["one", "four", "three", "strong", "another", "complete", "breakfast", "acquainted"];
  const page = quotes.flatMap(text => Array(8).fill(text));
  const rows = [...page, ...page];
  await client.query(`insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset,ingested_at)
    select $1, text, n*100, n*100+length(text), now()+n*interval '1 second'
    from unnest($2::text[]) with ordinality fixture(text,n)`, [episode, rows]);
  const calls = [];
  const embed = async texts => {
    calls.push(texts);
    return texts.map(text => [text.length, ...Array(767).fill(0)]);
  };
  const result = await sweep.runEmbeddingSweep(client, { schema: "brain_dev", scope: { source_id }, embed });
  assert.equal(result.evidence, rows.length);
  const expected = WEIGHTS_DTYPE === "q8" ? quotes.map(q => [q]) : [quotes.slice(0, 1), quotes.slice(1, 5), quotes.slice(5)];
  assert.deepEqual(calls, [...expected, ...expected]);
  assert.equal((await client.query(`select count(*)::int as bad from brain_dev.evidence
    where (embedding::real[])[1] is distinct from length(quote)`)).rows[0].bad, 0);
});

test("excluded or unauthorized transfers cannot feed passage inference", async t => {
  const { client, close } = await createTbrainTestDatabase();
  t.after(close);
  const source_id = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label,exclusions) values($1,'test','Private',$2)",
    [source_id, JSON.stringify([{ kind: "topic", value: "pottery" }])]);
  const transfer = fixture({ source_id });
  await assert.rejects(importTransfer(client, "brain_dev", transfer), { code: "unauthorized" });
  await assert.rejects(importTransfer(client, "brain_dev", transfer, {
    authorized: true, allowedSourceIds: [source_id],
  }), { code: "excluded" });
  const embed = () => assert.fail("excluded transfer was passed to the model");
  const result = await sweep.runEmbeddingSweep(client, { schema: "brain_dev", scope: { source_id }, embed });
  assert.equal(result.evidence, 0);
  assert.equal((await indexStatus(client, "brain_dev", { source_id })).evidence.total, 0);
});
