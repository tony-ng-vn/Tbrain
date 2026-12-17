import test from "node:test";
import assert from "node:assert/strict";
import { STOPWORDS } from "../scripts/lib/retrieval/text.mjs";
import { recall } from "../scripts/recall.mjs";
import { isolatedDatabase, laneProbe } from "./helpers/tbrain-database.mjs";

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
    const probe = laneProbe(client);
    const answer = await recall(words, { client: probe, schema: "brain_dev", layer: "nodes" });
    assert.equal(answer.degraded, false, words);
    const fragments = probe.rows.filter(r => r.lane === "or:node").map(r => r.id);
    assert.deepEqual(fragments.sort(), rows.map(r => r.id).sort(), words);
  }
});
