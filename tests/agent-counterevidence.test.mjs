import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { recall } from "./helpers/rank-shadow.mjs";
import { importTransfer } from "../scripts/lib/tbrain-store.mjs";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";

const options = { schema: "brain_dev", embedQuery: async () => null };
const marker = "lilac orchard";

test("ten strong matches cannot hide an opposing story, even outside the shortlist", async t => {
  const { client } = await isolatedDatabase(t);
  const read = filters => recall(marker, { ...options, client, layer: "nodes", ...filters });
  const anchor = randomUUID(), other = randomUUID();
  await client.query(`insert into brain_dev.nodes(id,type,title,raw,body,created_at) values
    ($1,'note',$3,$3,$3,'2026-06-01'),($2,'note','Other plan','Tuesday','Tuesday','2026-01-01')`,
  [anchor, other, marker]);
  const add = count => client.query(`insert into brain_dev.nodes(type,title,raw,body,created_at)
    select 'note','Duplicate', $1, $1, '2026-06-01' from generate_series(1,$2::int)`, [marker, count]);
  const oppose = id => client.query("insert into brain_dev.edges(source,target,why) values($1,$2,'contradicts: the schedule changed')", [id, anchor]);
  await oppose(other);
  await add(8);
  assert.equal((await read()).state, "conflicting");
  await add(1);
  for (const fallback of [false, true]) {
    const result = await read(fallback ? { client: { query(sql, values) {
      if (/ as lane\b/.test(sql)) throw new Error("force separate lanes");
      return client.query(sql, values);
    } } } : {});
    assert.equal(result.state, "conflicting");
    assert.equal(result.hits.length, 10);
    for (const id of [anchor, other]) assert.ok(result.hits.some(hit => hit.node_id === id));
  }
  const dated = await read({ from: "2026-05-01T00:00:00Z" });
  assert.equal(dated.state, "supported");
  assert.ok(!dated.hits.some(hit => hit.node_id === other));
  const failed = await read({ client: { query(sql, values) {
    if (/with hop as/.test(sql)) throw new Error("private failure");
    return client.query(sql, values);
  } } });
  assert.equal(failed.counterevidence_incomplete, true);
  assert.equal(failed.state, "partial");
  assert.doesNotMatch(failed.note, /private failure/);
  const extra = await client.query(`insert into brain_dev.nodes(type,title,raw,body)
    select 'note','Opposite','Disagree','Disagree' from generate_series(1,26) returning id`);
  for (const row of extra.rows) await oppose(row.id);
  const overflow = await read();
  assert.equal(overflow.hits.length, 10);
  assert.equal(overflow.state, "conflicting");
  assert.equal(overflow.counterevidence_incomplete, true);
});

test("correction checks respect source, role and time and distinguish additional context", async t => {
  const { client } = await isolatedDatabase(t);
  const source = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'synthetic',$2)", [source, source]);
  const read = filters => recall(marker, { ...options, client, source_id: source, ...filters });
  const at = "2026-06-10T00:00:00Z";
  const append = (revision, text, kind = null, role = "user", time = at) => importTransfer(client, "brain_dev",
    fixture({ source_id: source, revision, messages: [{ id: null, role, speaker: null, at: time, fidelity: "verbatim", text }],
      relation: kind && { receipt_id: first.id, kind, note: "Revision of this synthetic source" } }),
    { authorized: true, allowedSourceIds: [source] });
  const first = await append("1", marker);
  await append("2", "Extra context", "supplements");
  await append("3", "Original export", "source_export");
  const supplement = await read();
  assert.equal(supplement.hits[0].has_later_revision, true);
  assert.equal(supplement.hits[0].has_correction, false);
  assert.ok(!supplement.counterevidence_incomplete);
  const outside = await append("4", "Other time", "correction", "user", "2026-07-01T00:00:00Z");
  const assistant = await append("5", "Other role", "correction", "assistant");
  const scope = { role: "user", from: at, until: at };
  const restricted = await read(scope);
  assert.equal(restricted.hits[0].has_correction, false);
  assert.ok(!restricted.counterevidence_incomplete);
  const fixed = await append("6", "The revised date is Tuesday.", "correction");
  const result = await read(scope);
  assert.equal(result.counterevidence_incomplete, true);
  assert.equal(result.hits[0].has_correction, true);
  assert.deepEqual(result.hits[0].correction_reads, [{ tool: "read_evidence", arguments: { id: fixed.evidence_ids[0], context: 0 } }]);
  for (const excluded of [outside, assistant]) {
    assert.ok(!JSON.stringify(result).includes(excluded.evidence_ids[0]));
  }
  assert.notEqual(result.state, "conflicting");
});

test("a low-ranked matching correction remains visible beside its original", async t => {
  const { client } = await isolatedDatabase(t);
  const source = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'synthetic',$2)", [source, source]);
  const save = (key, text, parent) => importTransfer(client, "brain_dev", fixture({
    source_id: source, source_key: key, revision: parent ? "2" : "1",
    messages: [{ id: null, role: "user", speaker: null, at: null, fidelity: "verbatim", text }],
    relation: parent ? { receipt_id: parent, kind: "correction", note: "Corrected location" } : null,
  }), { authorized: true, allowedSourceIds: [source] });
  const first = await save("original", marker);
  const correction = await save("original", marker + " is incorrect. " + "background ".repeat(200), first.id);
  for (let i = 0; i < 11; i++) await save("other" + i, marker);
  const result = await recall(marker, { ...options, client, source_id: source });
  assert.equal(result.hits.length, 10);
  assert.equal(result.state, "evidence");
  assert.ok(!result.counterevidence_incomplete);
  assert.ok(result.hits.find(hit => hit.provenance.archive_id === first.id)?.has_correction);
  assert.ok(result.hits.some(hit => hit.provenance.archive_id === correction.id));
});

test("an unseen pair remains eligible and a missing endpoint cannot silently support a claim", async t => {
  const { client } = await isolatedDatabase(t);
  const rows = (await client.query(`insert into brain_dev.nodes(type,title,raw,body)
    select 'note',$1,$1,$1 from generate_series(1,14) returning id`, [marker])).rows;
  const read = db => recall(marker, { ...options, client: db, layer: "nodes" });
  const shown = new Set((await read(client)).hits.map(h => h.node_id));
  const [a, b] = rows.filter(row => !shown.has(row.id));
  await client.query("insert into brain_dev.edges(source,target,why) values($1,$2,'contradicts: incompatible')", [a.id, b.id]);
  const both = await read(client);
  assert.equal(both.state, "conflicting");
  assert.ok([a, b].every(row => both.hits.some(hit => hit.node_id === row.id)));
  const missing = await read({ async query(sql, values) {
    const page = await client.query(sql, values);
    if (/with hop as/.test(sql)) page.rows[0].target = randomUUID();
    return page;
  } });
  assert.equal(missing.state, "partial");
  assert.equal(missing.counterevidence_incomplete, true);
});

test("large correcting revisions bound follow-up reads and signal omitted passages", async t => {
  const { client } = await isolatedDatabase(t);
  const source = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'synthetic',$2)", [source, source]);
  const save = packet => importTransfer(client, "brain_dev", fixture({ source_id: source, ...packet }), { authorized: true, allowedSourceIds: [source] });
  const message = text => ({ id: null, role: "user", speaker: null, at: null, fidelity: "verbatim", text });
  const first = await save({ messages: [message(marker)] });
  await save({ revision: "2", messages: Array.from({ length: 100 }, (_, i) => message("Replacement " + i)),
    relation: { receipt_id: first.id, kind: "correction", note: "Updated record" } });
  const result = await recall(marker, { ...options, client });
  assert.equal(result.counterevidence_incomplete, true);
  assert.equal(result.hits[0].correction_reads.length, 10);
  assert.equal(result.hits[0].corrections_truncated, true);
  assert.ok(!JSON.stringify(result).includes("Replacement"));
});
