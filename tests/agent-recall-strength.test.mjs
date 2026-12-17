import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NODE_EMBEDDING_CONFIG } from "../scripts/lib/embeddings.mjs";
import { STOPWORDS } from "../scripts/lib/retrieval/text.mjs";
import { recall } from "../scripts/recall.mjs";
import { isolatedDatabase } from "./helpers/tbrain-database.mjs";

test("strong meaning matches survive a shortlist crowded by overlapping fragment matches", async t => {
  const database = await isolatedDatabase(t);
  const client = database.client;
  const source = randomUUID(), episode = randomUUID(), evidence = randomUUID(), node = randomUUID();
  const query = [1, ...Array(767).fill(0)];
  const weak = JSON.stringify([0.6, 0.8, ...Array(766).fill(0)]);
  const strong = JSON.stringify(query);
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'recall_test','Strength test')", [source]);
  await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'Synthetic text')", [episode, source]);
  for (let i = 0; i < 32; i++) {
    const text = i % 2 ? `release automation fragment ${i}` : `understanding fragment ${i}`;
    await client.query("insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset,speaker,embedding) values($1,$2,$3,$4,'tony',$5::vector)",
      [episode, text, i * 100, i * 100 + text.length, weak]);
    await client.query("insert into brain_dev.nodes(type,title,raw,body,embedding,embedding_config) values('note','Fragment',$1,$1,$2::vector,$3)", [text, weak, NODE_EMBEDDING_CONFIG]);
  }
  const text = "I want to know why a change works before handing the task to a machine.";
  await client.query("insert into brain_dev.evidence(id,episode_id,quote,start_offset,end_offset,speaker,embedding) values($1,$2,$3,4000,4000+length($3),'tony',$4::vector)",
    [evidence, episode, text, strong]);
  await client.query("insert into brain_dev.nodes(id,type,title,raw,body,embedding,embedding_config) values($1,'note','Knowing the work',$2,$2,$3::vector,$4)", [node, text, strong, NODE_EMBEDDING_CONFIG]);
  const options = { client, schema: "brain_dev", embedQuery: async () => query };
  const result = await recall("release automation understanding", options);
  const ids = result.hits.slice(0, 2).map(hit => hit.node_id ?? hit.provenance?.evidence_id);
  assert.deepEqual(new Set(ids), new Set([evidence, node]), "weak overlap must not crowd out strong meaning matches before or after reranking");
  assert.equal(result.hits.length, 10, "fragments may still fill the remaining places");
  assert.ok(result.hits.slice(0, 2).every(hit => hit.match_strength === "strong"));
  assert.ok(result.hits.slice(2).every(hit => hit.match_strength === "partial"));

  const lexicalOnly = await recall("release automation understanding", { ...options, embedQuery: async () => null });
  assert.equal(lexicalOnly.state, "partial");
  assert.ok(lexicalOnly.hits.length > 0, "fragment search must still work when there is no strong match");
  assert.ok(lexicalOnly.hits.every(hit => hit.match_strength === "partial"));
});

test("fragment candidates agree with per-term matching for short, repeated and broad queries", async t => {
  const { client } = await isolatedDatabase(t);
  await client.query(`insert into brain_dev.nodes(type,title,raw,body)
    select 'note', text, text, text from unnest($1::text[]) text`,
    [["field", "fields", "orchard", "apple field", "red orchard", "apple orchard field", "field-trip", "orchard apple tree"]]);
  for (const words of ["field", "field orchard", "field fields", "field having", "field-trip orchard",
      "field apple tree", "field apple tree orchard red green yellow harvest wind spring summer winter"]) {
    const terms = words.split(" ").filter(term => !STOPWORDS.has(term));
    const { rows } = await client.query(`select id from brain_dev.nodes n
      where (select count(*) from unnest($1::text[]) term
             where n.fts @@ to_tsquery('english', term)) >= $2`, [terms, Math.min(2, terms.length)]);
    let fragments;
    const probe = { async query(sql, values) {
      const result = await client.query(sql, values);
      if (/ as lane\b/.test(sql)) fragments = result.rows.filter(r => r.lane === "or:node").map(r => r.id);
      return result;
    } };
    const answer = await recall(words, { client: probe, schema: "brain_dev", layer: "nodes", embedQuery: async () => null });
    assert.equal(answer.degraded, false, words);
    assert.deepEqual(fragments.sort(), rows.map(r => r.id).sort(), words);
  }
});

test("weak vector rows contribute rank without sending duplicate text or hiding edge and lexical matches", async t => {
  const { client } = await isolatedDatabase(t);
  const query = [1, ...Array(767).fill(0)];
  const weak = JSON.stringify([0.6, 0.8, ...Array(766).fill(0)]);
  const source = randomUUID(), episode = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'synthetic','Synthetic')", [source]);
  await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'Synthetic')", [episode, source]);
  const quote = "Bonsai exhibit details";
  await client.query(`insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset,speaker,embedding)
    values ($1,$2,0,length($2),'tony',$3::vector)`, [episode, quote, weak]);
  const bodies = ["Bonsai exhibit plans", "Venue", "Opening times", "Unrelated text"];
  const nodes = await client.query(`insert into brain_dev.nodes(type,title,raw,body,embedding,embedding_config)
    select 'note',text,text,text,$2::vector,$3 from unnest($1::text[]) text returning id,body`, [bodies, weak, NODE_EMBEDDING_CONFIG]);
  const id = body => nodes.rows.find(row => row.body === body).id;
  await client.query("insert into brain_dev.edges(source,target,why) values($1,$2,'Bonsai exhibit schedule')", [id("Venue"), id("Opening times")]);
  let vectors;
  const probe = { async query(sql, args) {
    const result = await client.query(sql, args);
    if (/ as lane\b/.test(sql)) vectors = result.rows.filter(r => r.lane.startsWith("vector:"));
    return result;
  } };
  const answer = await recall("bonsai exhibit", { client: probe, schema: "brain_dev", embedQuery: async () => query });
  assert.equal(answer.degraded, false);
  assert.equal(vectors.length, 5);
  assert.ok(vectors.every(r => r.body === null && r.quote === null));
  assert.equal(answer.hits.find(h => h.layer === "evidence").quote, quote);
  assert.deepEqual(answer.hits.filter(h => h.layer === "node").map(h => h.body).sort(), bodies.slice(0, 3).sort());
});
