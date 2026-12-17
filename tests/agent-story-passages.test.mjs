import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { transactionFixture } from "./helpers/tbrain-database.mjs";
import { runEmbeddingSweep } from "../scripts/embed-sweep.mjs";
import { recall } from "../scripts/recall.mjs";
import { indexStatus } from "../scripts/lib/index-status.mjs";
import { embedStory, storyWindows } from "../scripts/lib/story-passages.mjs";

const transaction = transactionFixture();

const schema = "brain_dev";
const parts = ["First paragraph", "Middle paragraph", "Last paragraph \u{1f31c}"];
const filler = "\r\n" + "Side notes \u{1f4a1} ".repeat(190) + "\r\n";
const body = "  " + parts.join(filler) + "\r\n\t ";
const vector = axis => Array.from({ length: 768 }, (_, i) => Number(i === axis));
const embed = async texts => texts.map(text => vector(parts.indexOf(text) + 1));

const search = (client, axis, options = {}) => recall("saxophone", {
  client, schema, embedQuery: async () => vector(axis), ...options,
});

async function setup(t) {
  const client = await transaction(t);
  const { rows: [{ id }] } = await client.query(`insert into brain_dev.nodes (type,title,raw,body,created_at)
    values ('story','Journal',$1,$1,'2026-01-01T00:00:00Z') returning id`, [body]);
  const sweep = (options = {}) => runEmbeddingSweep(client, { schema, embed, ...options });
  const status = async () => (await indexStatus(client, schema)).nodes;
  const flag = process.env.TBRAIN_STORY_PASSAGES;
  t.after(() => {
    if (flag === undefined) delete process.env.TBRAIN_STORY_PASSAGES;
    else process.env.TBRAIN_STORY_PASSAGES = flag;
  });
  delete process.env.TBRAIN_STORY_PASSAGES;
  assert.equal((await sweep()).nodes, 1);
  assert.equal((await status()).pending, 0);
  process.env.TBRAIN_STORY_PASSAGES = "1";
  return { client, sweep, id, status };
}

test("story offsets resume under the row budget and exclude scoped repairs", async t => {
  const { client, status, sweep } = await setup(t);
  assert.equal((await status()).pending, 1);
  const source_id = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'test','Scoped')", [source_id]);
  await sweep({ scope: { source_id }, embed: () => assert.fail("scoped repair read a node") });
  assert.equal((await status()).pending, 1);
  assert.equal((await sweep({ limit: 1 })).passages, 1);
  assert.equal((await status()).pending, 0);
  await sweep({ embed: () => assert.fail("unchanged story was recomputed") });
  const rows = await client.query(`select lower(r) as start, upper(r) as stop, vector_dims(v) as dims
    from brain_dev.nodes, unnest(story_offsets, story_embeddings) as slots(r,v)`);
  assert.deepEqual(rows.rows.map(r => body.slice(r.start, r.stop)), parts);
  assert.ok(rows.rows.every(r => r.dims === 768));
});

test("all writers invalidate passages including edits undone during inference", async t => {
  const { client, sweep, status } = await setup(t);
  const undo = async column => {
    await client.query(`update brain_dev.nodes set ${column} = 'Changed'`);
    await client.query(`update brain_dev.nodes set ${column} = $1`, [column === "title" ? "Journal" : body]);
  };
  const paused = await sweep({ embed: async texts => { await undo("body"); return embed(texts); } });
  assert.equal(paused.passages, 0);
  for (const column of ["title", "raw", "body"]) {
    await sweep();
    assert.equal((await status()).pending, 0);
    await undo(column);
    const { rows: [row] } = await client.query("select story_offsets, story_embeddings, story_profile from brain_dev.nodes");
    assert.deepEqual(row, { story_offsets: null, story_embeddings: null, story_profile: null });
    assert.equal((await status()).pending, 1);
  }
});

test("one long paragraph never splits a surrogate pair or loses its last character", () => {
  const text = "a" + "\u{1f4a1}".repeat(2500) + "z";
  const windows = storyWindows(text);
  assert.equal(windows.length, 3);
  assert.equal(windows[0].start, 0);
  assert.equal(windows.at(-1).end, text.length);
  for (const window of windows) {
    assert.equal(text.slice(window.start, window.end), window.text);
    assert.ok(window.text.length <= 384 && window.text.isWellFormed());
  }
});

test("repeated lines share inference only within one story", async () => {
  const seen = [];
  const repeated = ("Identical line\n").repeat(250);
  const record = async texts => { seen.push(...texts); return embed(texts); };
  for (let i = 0; i < 2; i++) {
    const windows = await embedStory(repeated, record);
    assert.equal(windows.length, 3);
    assert.equal(new Set(windows.map(w => w.start)).size, 3);
  }
  assert.deepEqual(seen, ["Identical line", "Identical line"]);
});

test("a competing profile change prevents story writeback", async t => {
  const { client, sweep, status } = await setup(t);
  const changed = await sweep({ embed: async texts => {
    await client.query("update brain_dev.nodes set story_profile = 'other'");
    return embed(texts);
  } });
  assert.equal(changed.passages, 0);
  assert.equal((await status()).pending, 1);
  assert.equal((await sweep()).passages, 1);
  await client.query("update brain_dev.nodes set story_revision = -1");
  assert.equal((await status()).pending, 1);
  assert.equal((await sweep()).passages, 1);
});

test("search returns one exact readable excerpt and respects every scope", async t => {
  const { client, id, sweep } = await setup(t);
  await sweep();
  for (const [i, line] of parts.entries()) {
    const answer = await search(client, i + 1);
    assert.equal(answer.degraded, false, answer.note);
    assert.equal(answer.hits.length, 1);
    const [hit] = answer.hits;
    assert.equal(hit.node_id, id);
    assert.equal(hit.body_offset, body.indexOf(line));
    assert.equal(hit.body, line);
    assert.equal(hit.body_length, body.length);
    assert.equal(hit.body_truncated, true);
    assert.equal(hit.read.arguments.id, id);
  }
  const date = "2026-01-01T00:00:00Z";
  assert.equal((await search(client, 3, { from: date, until: date })).hits[0]?.body, parts[2]);
  for (const options of [{ until: "2025-12-31T00:00:00Z" }, { source_id: randomUUID() }, { role: "user" }, { layer: "evidence" }]) {
    const answer = await search(client, 3, options);
    assert.equal(answer.degraded, false, answer.note);
    assert.deepEqual(answer.hits, []);
  }
  delete process.env.TBRAIN_STORY_PASSAGES;
  assert.deepEqual((await search(client, 3)).hits, []);
  assert.equal((await search(client, 0)).hits[0]?.node_id, id);
});

test("stale profiles and edits disappear, including in per-lane recovery", async t => {
  const { client, sweep } = await setup(t);
  await sweep();
  const fallback = { query(sql, ...args) {
    if (/ as lane\b/.test(sql)) throw new Error("force fallback");
    return client.query(sql, ...args);
  } };
  const answer = await search(fallback, 3);
  assert.equal(answer.degraded, true);
  assert.equal(answer.hits[0]?.body, parts[2]);
  for (const change of ["story_profile='old'", "story_revision=-1", "embedding_config='unknown'", "body='Replacement'"]) {
    await client.query(`update brain_dev.nodes set ${change}`);
    assert.deepEqual((await search(client, 3)).hits, []);
    assert.deepEqual((await search(fallback, 3)).hits, []);
    if (change.startsWith("body")) break;
    await sweep();
    assert.equal((await search(client, 3)).hits[0]?.body, parts[2]);
  }
});
