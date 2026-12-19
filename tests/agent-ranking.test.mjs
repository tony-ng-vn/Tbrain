import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isolatedDatabase, laneProbe } from "./helpers/tbrain-database.mjs";
import { recall } from "./helpers/rank-shadow.mjs";
import { tokenize } from "../scripts/lib/retrieval/text.mjs";
import { importTransfer } from "../scripts/lib/tbrain-store.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
const runs = process.env.TBRAIN_RANK_BENCH === "1" ? 20 : 2;
const p95 = values => values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
const key = hit => hit.node_id ?? hit.provenance.evidence_id;
const marker = "orchard festival";

const cases = [
  ["en", "keyword", "harbor telescope", "The harbor telescope arrived"],
  ["vi", "keyword", "b\u1ebfn thuy\u1ec1n", "T\u00f4i t\u1edbi b\u1ebfn thuy\u1ec1n"],
  ["en", "typo", "buterfly sketcbook", "Butterfly sketchbook"],
  ["vi", "typo", "v\u01b0\u1eddn chah t\u01b0\u01a1i", "V\u01b0\u1eddn chanh t\u01b0\u01a1i"],
  ["en", "keyword", "silver compass", "A silver compass at dawn"],
  ["vi", "keyword", "c\u00e0 ph\u00ea", "Qu\u00e1n c\u00e0 ph\u00ea nh\u1ecf"],
  ["en", "typo", "pinapple juce", "Pineapple juice"],
  ["vi", "typo", "khug c\u1eeda", "Khung c\u1eeda"],
  ["en", "prefix", "watercol", "Watercolor orchard"],
  ["vi", "prefix", "tran", "Tranh phong c\u1ea3nh"],
];

test("Vietnamese words remain whole in vocabulary and typo detection", () => {
  const text = cases[3][3].toLowerCase();
  assert.deepEqual(tokenize(text).terms, text.split(" "));
});

test("held-out bilingual candidate, ordering and source contracts", async t => {
  const { client } = await isolatedDatabase(t);
  const options = { client, schema: "brain_dev" };
  const insertNode = async title => (await client.query(`insert into brain_dev.nodes(type,title,raw,body)
    values('note',$1,$1,$1) returning id`, [title])).rows[0].id;
  const ids = [];
  for (const [, , , title] of cases) ids.push(await insertNode(title));
  for (const prefix of ["Watercolor", "Tranh"]) {
    for (let i = 0; i < 36; i++) await insertNode(prefix + " landscape " + i);
  }
  for (let i = 0; i < cases.length; i++) {
    const [locale, family, query] = cases[i];
    const samples = [], lane = family === "keyword" ? "and" : "trigram";
    const expected = family === "prefix"
      ? new Set((await client.query("select id from brain_dev.nodes where lower(title) like lower($1) || '%'", [query])).rows.map(row => row.id))
      : new Set([ids[i]]);
    assert.ok(expected.size > 0);
    let first = 0, topTen = 0, present = 0, direct = 0;
    for (let run = 0; run < runs; run++) {
      const probe = laneProbe(client);
      const start = performance.now();
      const result = await recall(query, { ...options, client: probe });
      samples.push(performance.now() - start);
      const { rows } = probe;
      present += new Set(rows.filter(r => expected.has(r.id)).map(r => r.id)).size / expected.size;
      direct += Number(rows.some(r => expected.has(r.id) && r.lane === lane + ":node"));
      first += Number(expected.has(result.hits[0]?.node_id));
      topTen += result.hits.filter(h => expected.has(h.node_id)).length / Math.min(10, expected.size);
    }
    const fraction = n => +(n / samples.length).toFixed(3);
    t.diagnostic(JSON.stringify({ locale, family, samples: samples.length, lane, laneHit: fraction(direct), candidateRecall: fraction(present),
      topOne: fraction(first), recallAt10: fraction(topTen), p95ms: runs === 20 ? +p95(samples).toFixed(2) : undefined }));
    if (family !== "typo") assert.equal(direct, samples.length, locale + " " + family + " candidate");
    assert.equal(first, samples.length, locale + " " + family + " first place");
    assert.equal(topTen, samples.length, locale + " " + family + " top ten");
  }
  const source = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'synthetic',$2)", [source, source]);
  const at = "2026-02-02T15:00:00Z";
  const save = (source_key, revision, parent, kind, role = "user", time = at) => importTransfer(client, "brain_dev", fixture({
    source_id: source, source_key, revision, relation: parent ? { receipt_id: parent, kind, note: "Synthetic import" } : null,
    messages: [{ id: "message-1", text: marker, speaker: null, role, at: time, fidelity: "verbatim" }],
  }), { authorized: true, allowedSourceIds: [source] });
  const original = await save("one", "1");
  await save("one", "2", original.id, "source_export");
  const other = await save("two", "1");
  const corrected = await save("two", "2", other.id, "correction");
  await save("third", "1", null, null, "assistant");
  await save("fourth", "1", null, null, "user", null);
  const scoped = await recall(marker, { ...options, source_id: source, role: "user", from: at, until: at });
  assert.equal(scoped.hits.length, 3, "one repeated source, plus both sides of a correction");
  assert.ok(scoped.hits.every(h => h.role === "user" && h.provenance.source_id === source));
  for (const packet of [other, corrected]) assert.ok(scoped.hits.map(key).includes(packet.evidence_ids[0]));
});
