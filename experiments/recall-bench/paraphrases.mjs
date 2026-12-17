// Run with node experiments/recall-bench/paraphrases.mjs and a loopback DATABASE_URL_DEV.
// The development set reproduces #85. Keep the second set separate for validation.
// Each holdout pair asks about the same topic, then changes one essential detail.
// Warm timings include database retrieval, ranking and formatting, excluding inference.
import assert from "node:assert/strict";
import { createTbrainTestDatabase, laneProbe } from "../../tests/helpers/tbrain-database.mjs";
import { recall } from "../../scripts/recall.mjs";
import { embedDocuments, embedQuery, disposeEmbeddingModel, NODE_EMBEDDING_CONFIG } from "../../scripts/lib/embeddings.mjs";

// The original benchmark embeds the title alone. The production sweep also embeds raw and readable text.
// Each record contains locale, title, keyword, typo, paraphrase, two misses and a separate validation pair.
const docs = [
  ["en", "Celadon pottery class", "Celadon pottery", "celadon potery",
    "How did I learn to make green ceramic bowls?", "How did I learn to make blue glass cups?", "How do I replace my laptop battery?",
    "How was the shiny finish added to those clay dishes?", "How was the shiny finish added to those copper pans?"],
  ["en", "Linen notebook binding", "Linen binding", "notebok bindng",
    "Where did I sew the pages of a journal?", "Where did I sew the seams of a jacket?", "When did we collect a new telescope?",
    "How were the sheets of paper sewn together into one volume?", "How were the strips of fabric sewn together into one garment?"],
  ["en", "Rooftop beehive inspection", "Rooftop beehive", "rooftpo beehve",
    "Checking the honey colony above the building", "Checking the pigeon nest above the building", "When did I miss my flight?",
    "What did we check for in the honeybee colony on the roof?", "What did we check for in the wasp nest on the roof?"],
  ["en", "Mushroom risotto recipe", "Mushroom risotto", "mushrom risoto",
    "How do I cook creamy rice with fungi?", "How do I cook creamy noodles with garlic?", "How did we repair our leaking pipes?",
    "Which Italian rice dish did I make using porcini?", "Which Italian pasta dish did I make using basil?"],
  ["en", "Bicycle brake adjustment", "Brake adjustment", "bicyle brke",
    "How did I fix a squeaky lever on my bike?", "How did I fix the rusty bell on my bike?", "Fixing a snapped guitar string",
    "Why did my road bike take too long to stop?", "Why did my road bike lose air in the front tire?"],
  ["en", "Origami crane demonstration", "Origami crane", "origmi crne",
    "Watching someone fold a bird out of paper", "Watching someone fold a napkin into a fan", "Where did I plant corn last spring?",
    "How did we learn to fold a paper bird?", "How did we learn to fold a paper boat?"],
  ["vi", "N\u1ed3i ch\u00e8 \u0111\u1eadu xanh", "ch\u00e8 \u0111\u1eadu", "ch\u00e8 \u0111\u1eadu xah",
    "M\u00f3n tr\u00e1ng mi\u1ec7ng b\u1eb1ng h\u1ea1t ng\u1ecdt", "M\u00f3n tr\u00e1ng mi\u1ec7ng b\u1eb1ng tr\u00e1i c\u00e2y t\u01b0\u01a1i", "Khi n\u00e0o t\u00f4i thi l\u00e1i \u00f4 t\u00f4?",
    "T\u00f4i d\u00f9ng lo\u1ea1i h\u1ea1t g\u00ec \u0111\u1ec3 n\u1ea5u m\u00f3n ng\u1ecdt?", "T\u00f4i d\u00f9ng lo\u1ea1i h\u1ea1t g\u00ec \u0111\u1ec3 tr\u1ed9n salad?"],
  ["vi", "S\u1eeda phanh xe \u0111\u1ea1p", "phanh xe", "s\u1eeda phan xe",
    "L\u00e0m sao \u0111\u1ec3 b\u00e1nh sau d\u1eebng l\u1ea1i?", "L\u00e0m sao \u0111\u1ec3 m\u00e1y bay d\u1eebng l\u1ea1i?", "C\u00e1ch thay m\u00e0n h\u00ecnh \u0111i\u1ec7n tho\u1ea1i",
    "T\u1ea1i sao b\u00e1nh tr\u01b0\u1edbc kh\u00f4ng ch\u1ecbu ng\u1eebng quay?", "T\u1ea1i sao c\u00e1nh qu\u1ea1t kh\u00f4ng ch\u1ecbu ng\u1eebng quay?"],
  ["vi", "V\u01b0\u1eddn hoa h\u1ed3ng", "hoa h\u1ed3ng", "v\u01b0\u1eddn hoa h\u1ed3g",
    "B\u00f4ng \u0111\u1ecf c\u00f3 gai tr\u1ed3ng \u1edf \u0111\u00e2u?", "Hoa v\u00e0ng kh\u00f4ng gai m\u1ecdc \u1edf \u0111\u00e2u?", "T\u00f4i \u0111\u1ec3 ch\u00eca kh\u00f3a \u1edf \u0111\u00e2u?",
    "T\u00f4i tr\u1ed3ng nh\u1eefng b\u00f4ng c\u00f3 gai \u1edf ch\u1ed7 n\u00e0o?", "T\u00f4i tr\u1ed3ng nh\u1eefng c\u00e2y c\u00f3 qu\u1ea3 \u1edf ch\u1ed7 n\u00e0o?"],
  ["vi", "Chuy\u1ebfn t\u00e0u \u0111\u00eam", "Chuy\u1ebfn t\u00e0u", "chuy\u1ebfn t\u00e0u \u0111\u00eamx",
    "H\u00e0nh tr\u00ecnh \u0111\u01b0\u1eddng s\u1eaft sau khi m\u1eb7t tr\u1eddi l\u1eb7n", "H\u00e0nh tr\u00ecnh b\u1eb1ng thuy\u1ec1n tr\u01b0\u1edbc khi m\u1eb7t tr\u1eddi m\u1ecdc", "L\u00fd do t\u00f4i kh\u00f4ng \u0103n h\u1ea3i s\u1ea3n",
    "T\u00f4i \u0111i b\u1eb1ng \u0111\u01b0\u1eddng s\u1eaft khi tr\u1eddi \u0111\u00e3 t\u1ed1i", "T\u00f4i \u0111i b\u1eb1ng m\u00e1y bay khi tr\u1eddi \u0111\u00e3 t\u1ed1i"],
  ["vi", "S\u00e1ch l\u1ecbch s\u1eed", "l\u1ecbch s\u1eed", "s\u00e1ch l\u1ecbch s\u1eeda",
    "T\u00f4i \u0111\u1ecdc g\u00ec v\u1ec1 qu\u00e1 kh\u1ee9?", "T\u00f4i \u0111\u1ecdc g\u00ec v\u1ec1 t\u01b0\u01a1ng lai?", "L\u1ea7n \u0111\u1ea7u ti\u00ean nu\u00f4i m\u00e8o",
    "Cu\u1ed1n n\u00e0o k\u1ec3 v\u1ec1 nh\u1eefng th\u1ebf k\u1ef7 \u0111\u00e3 qua?", "Cu\u1ed1n n\u00e0o k\u1ec3 v\u1ec1 b\u00ed quy\u1ebft l\u00e0m gi\u00e0u?"],
  ["vi", "L\u1edbp h\u1ecdc g\u1ed1m", "h\u1ecdc g\u1ed1m", "l\u1edbp h\u1ecdc g\u1ed1mm",
    "N\u01a1i t\u00f4i t\u1eadp n\u1eb7n \u0111\u1ea5t s\u00e9t", "N\u01a1i t\u00f4i t\u1eadp v\u1ebd ch\u00e2n dung", "T\u00f4i mua c\u0103n nh\u00e0 ven s\u00f4ng",
    "Bu\u1ed5i t\u1eadp l\u00e0m b\u00ecnh t\u1eeb \u0111\u1ea5t nung \u1edf \u0111\u00e2u?", "Bu\u1ed5i t\u1eadp l\u00e0m b\u00e1nh t\u1eeb b\u1ed9t m\u00ec \u1edf \u0111\u00e2u?"],
];
const extra = ["Schedule a library pickup", "Meeting at the park", "Neighborhood road construction", "Renew the concert tickets", "Buy fresh milk", "Patiently waiting for a letter", "The new office printer", "The first day of school"];

const queries = [];
const corpus = docs.map(d => d[1]);
for (let day = 1; day <= 12; day++) corpus.push(...extra.map(t => t + " on June " + day));
const { client, close } = await createTbrainTestDatabase();
try {
  for (let start = 0; start < corpus.length; start += 8) {
    const texts = corpus.slice(start, start + 8);
    const vectors = await embedDocuments(texts);
    for (const [offset, text] of texts.entries()) {
      const inserted = await client.query(`insert into brain_dev.nodes(type,title,raw,body,embedding,embedding_config)
        values ('note',$1,$1,$1,$2::vector,$3) returning id`, [text, JSON.stringify(vectors[offset]), NODE_EMBEDDING_CONFIG]);
      const doc = docs[start + offset];
      if (!doc) continue;
      const [locale, , keyword, typo, paraphrase, similar, unrelated, validation, negative] = doc;
      for (const q of [similar, unrelated]) queries.push({ locale, family: "nearMiss", q });
      for (const [family, q] of Object.entries({ keyword, typo, paraphrase, validation })) {
        queries.push({ locale, family, q, target: inserted.rows[0].id });
      }
      queries.push({ locale, family: "negative", q: negative });
    }
  }
  for (const [locale, titles] of Object.entries({ en: ["Seabirds", "Canoe", "Gravel", "Wildflowers"],
    vi: ["G\u1ea1o", "Ch\u1ee3", "N\u01b0\u1edbc", "Khung"] })) {
    for (const q of titles) {
      await client.query(`insert into brain_dev.nodes(type,title,raw,body)
        select 'note',$1 || repeat('!',i),'the','the' from generate_series(1,40) i`, [q]);
      const { rows } = await client.query("insert into brain_dev.nodes(type,title,raw,body) values('note',$1,'the','the') returning id", [q]);
      queries.push({ locale, family: "literal", q, target: rows[0].id });
    }
  }
  await client.query(`insert into brain_dev.nodes(type,title,raw,body)
    select 'note','Bike repair notebook '||i,'Extra example','Extra example' from generate_series(1,2000) i`);
  await client.query("vacuum analyze brain_dev.nodes");

  const metrics = {};
  for (const { locale, family, q, target } of queries) {
    const vector = family === "literal" ? null : await embedQuery(q);
    const key = locale + "-" + family;
    const bucket = metrics[key] ??= { queries: 0, candidates: 0, top1: 0, top10: 0, returned: 0, strong: 0, ms: [] };
    for (let i = 0; i <= 8; i++) {
      const probe = laneProbe(client);
      const start = performance.now();
      const result = await recall(q, { client: probe, schema: "brain_dev", layer: "nodes", embedQuery: async () => vector });
      const elapsed = performance.now() - start;
      assert.equal(result.degraded, false, result.note);
      assert.ok(probe.rows, "missing SQL candidate trace");
      if (i > 0) { bucket.ms.push(elapsed); continue; }
      bucket.queries++;
      bucket.returned += Number(result.hits.length > 0);
      bucket.strong += Number(result.hits.some(hit => hit.match_strength === "strong"));
      if (target) {
        bucket.candidates += Number(probe.rows.some(r => r.id === target));
        bucket.top1 += Number(result.hits[0]?.node_id === target);
        bucket.top10 += Number(result.hits.some(h => h.node_id === target));
      }
    }
  }
  for (const [family, { ms, ...counts }] of Object.entries(metrics)) {
    ms.sort((a, b) => a - b);
    const percentile = p => +ms[Math.ceil(ms.length * p) - 1].toFixed(3);
    console.log(JSON.stringify({ family, ...counts, runs: ms.length, p50: percentile(0.5), p95: percentile(0.95) }));
  }
} finally {
  await close();
  await disposeEmbeddingModel();
}
