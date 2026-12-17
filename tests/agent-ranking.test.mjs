import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isolatedDatabase, laneProbe } from "./helpers/tbrain-database.mjs";
import { recall } from "./helpers/rank-shadow.mjs";
import { tokenize } from "../scripts/lib/retrieval/text.mjs";
import { importTransfer } from "../scripts/lib/tbrain-store.mjs";
import { fixture } from "./helpers/tbrain-fixture.mjs";
import { NODE_EMBEDDING_CONFIG } from "../scripts/lib/embeddings.mjs";

const vector = axis => Array.from({ length: 768 }, (_, i) => Number(i === axis));
const p95 = values => values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
const key = hit => hit.node_id ?? hit.provenance.evidence_id;
const marker = "orchard festival";

// Fixed queries, independent of the bench generator. Vectors exercise retrieval
// mechanics with known distances, without loading or evaluating a language model.
const cases = [
  ["en", "keyword", "harbor telescope", "The harbor telescope arrived"],
  ["vi", "keyword", "b\u1ebfn thuy\u1ec1n", "T\u00f4i t\u1edbi b\u1ebfn thuy\u1ec1n"],
  ["en", "typo", "buterfly sketcbook", "Butterfly sketchbook"],
  ["vi", "typo", "v\u01b0\u1eddn chah t\u01b0\u01a1i", "V\u01b0\u1eddn chanh t\u01b0\u01a1i"],
  ["en", "vector", "fix the roof", "Repairing broken shingles"],
  ["vi", "vector", "mua s\u00e1ch", "Hi\u1ec7u truy\u1ec7n c\u0169"],
  ["en", "keyword", "silver compass", "A silver compass at dawn"],
  ["vi", "keyword", "c\u00e0 ph\u00ea", "Qu\u00e1n c\u00e0 ph\u00ea nh\u1ecf"],
  ["en", "typo", "pinapple juce", "Pineapple juice"],
  ["vi", "typo", "khug c\u1eeda", "Khung c\u1eeda"],
  ["en", "vector", "finding directions", "Navigation with a map"],
  ["vi", "vector", "\u0111i ch\u1ee3", "S\u1eafm rau cho b\u1eefa t\u1ed1i"],
  ["en", "prefix", "watercol", "Watercolor orchard"],
  ["vi", "prefix", "tran", "Tranh phong c\u1ea3nh"],
];

test("Vietnamese words remain whole in vocabulary and typo detection", () => {
  const text = cases[3][3].toLowerCase();
  assert.deepEqual(tokenize(text).terms, text.split(" "));
});

test("held-out bilingual candidate, ordering and source contracts", async t => {
  const { client } = await isolatedDatabase(t);
  const options = { client, schema: "brain_dev", embedQuery: async () => null };
  const insertNode = async (title, axis) => (await client.query(`insert into brain_dev.nodes(type,title,raw,body,embedding,embedding_config)
    values('note',$1,$1,$1,$2::vector,$3) returning id`, [title, axis == null ? null : JSON.stringify(vector(axis)), NODE_EMBEDDING_CONFIG])).rows[0].id;
  const ids = [];
  for (const [, , , title] of cases) ids.push(await insertNode(title, ids.length));
  for (const prefix of ["Watercolor", "Tranh"]) {
    for (let i = 0; i < 36; i++) await insertNode(prefix + " landscape " + i, 47);
  }
  for (let i = 0; i < cases.length; i++) {
    const [locale, family, query] = cases[i];
    const samples = [], lane = family === "vector" ? "vector" : family === "keyword" ? "and" : "trigram";
    const expected = family === "prefix"
      ? new Set((await client.query("select id from brain_dev.nodes where lower(title) like lower($1) || '%'", [query])).rows.map(row => row.id))
      : new Set([ids[i]]);
    assert.ok(expected.size > 0);
    let first = 0, topTen = 0, present = 0, direct = 0;
    for (let run = 0; run < 20; run++) {
      const probe = laneProbe(client);
      const start = performance.now();
      const result = await recall(query, { ...options, client: probe, embedQuery: async () => family === "vector" ? vector(i) : null });
      samples.push(performance.now() - start);
      const { rows } = probe;
      present += new Set(rows.filter(r => expected.has(r.id)).map(r => r.id)).size / expected.size;
      direct += Number(rows.some(r => expected.has(r.id) && r.lane === lane + ":node"));
      first += Number(expected.has(result.hits[0]?.node_id));
      topTen += result.hits.filter(h => expected.has(h.node_id)).length / Math.min(10, expected.size);
    }
    const fraction = n => +(n / samples.length).toFixed(3);
    t.diagnostic(JSON.stringify({ locale, family, samples: samples.length, lane, laneHit: fraction(direct), candidateRecall: fraction(present),
      topOne: fraction(first), recallAt10: fraction(topTen), p95ms: +p95(samples).toFixed(2) }));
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

test("measure a date-filtered approximate vector scan against exact distances", async t => {
  const { client } = await isolatedDatabase(t);
  await client.query(`insert into brain_dev.nodes(type,title,raw,body,created_at,embedding,embedding_config)
    select 'note','Synthetic','Body','Body',case when i <= 72 then '2025-01-01' else '2026-01-01' end::date,
      (array[1, i::real / 100] || array_fill(0::real,array[766]))::vector, $1 from generate_series(1,100) i`, [NODE_EMBEDDING_CONFIG]);
  const sql = "select id from brain_dev.nodes where created_at >= '2026-01-01' and embedding_config=$2 order by ";
  const params = [JSON.stringify(vector(0)), NODE_EMBEDDING_CONFIG];
  const approximate = sql + "embedding <=> $1::vector limit 10";
  const exact = sql + "(embedding <=> $1::vector) + 0 limit 10";
  // Isolate the HNSW diagnostic from the competing date index plus a sort.
  // Restore normal planning for the exact oracle and the product query.
  await client.query("begin; set local enable_seqscan=off; set local enable_sort=off; set local jit=off");
  const plan = await client.query("explain (format json) " + approximate, params);
  assert.match(JSON.stringify(plan.rows), /nodes_embedding_idx/);
  const found = (await client.query(approximate, params)).rows.map(row => row.id);
  await client.query("commit");
  const oracle = (await client.query(exact, params)).rows.map(row => row.id);
  assert.equal(oracle.length, 10);
  const recallAt10 = found.filter(id => oracle.includes(id)).length / oracle.length;
  const samples = [];
  let product;
  for (let i = 0; i < 20; i++) {
    const start = performance.now();
    const result = await recall("fine ceramics", { client, schema: "brain_dev", layer: "nodes",
      from: "2026-01-01T00:00:00Z", embedQuery: async () => vector(0) });
    samples.push(performance.now() - start);
    assert.equal(result.degraded, false);
    product = result.hits.map(key);
    assert.deepEqual(product, oracle);
  }
  t.diagnostic(JSON.stringify({ family: "filtered-vector", recallAt10, rows: found.length,
    productRecall: product.filter(id => oracle.includes(id)).length / oracle.length, p95ms: +p95(samples).toFixed(2) }));
});
