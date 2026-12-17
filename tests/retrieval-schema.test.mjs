import test from "node:test";
import assert from "node:assert/strict";
import { loadEnvLocal } from "./helpers/local-env.mjs";
import { schemaTests } from "./helpers/schema-tests.mjs";

loadEnvLocal();

test("retrieval schema and derived text", async t => {
  const { sql, transaction, insertEpisode } = await schemaTests(t);
  for (const table of ["evidence", "nodes"]) await t.test(table + " column and index contracts", async () => {
    const [fts] = await sql(`select attname,attnotnull,attgenerated,format_type(atttypid,atttypmod) as type
      from pg_attribute where attrelid=$1::regclass and attname='fts' and not attisdropped
      order by attname`, "brain_dev." + table);
    assert.equal(fts.attname, "fts");
    assert.equal(fts.type, "tsvector");
    assert.equal(fts.attgenerated, "s");
    const indexes = await sql("select indexdef from pg_indexes where schemaname='brain_dev' and tablename=$1", table);
    if(table==="nodes") assert.ok(indexes.some(row=>/\(created_at DESC, id\)/i.test(row.indexdef)));
    assert.ok(indexes.some(row => /using gin .*fts/i.test(row.indexdef)), "GIN text index");
  });

  const insert = "insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset) values ($1,$2,0,$3)";
  await transaction("English quote search ", async () => {
    const text = "the sky over safford arizona was clear";
    const [row] = await sql(`${insert} returning id, fts = to_tsvector('english',quote) as matches,
      fts @@ websearch_to_tsquery('english','arizona') as found`, await insertEpisode(text), text, text.length);
    assert.equal(row.matches, true);
    assert.equal(row.found, true);
  });

  await transaction("node text weights title over raw over body", async () => {
    const rows = await sql(`insert into brain_dev.nodes(type,title,raw,body)
      values ('moment','yosemite trip','i felt the mountain silence','a readable line')
      returning fts=(setweight(to_tsvector('english',title),'A')
        || setweight(to_tsvector('english',raw),'B') || setweight(to_tsvector('english',body),'C')) as matches,
        fts @@ websearch_to_tsquery('english','mountain silence') as found`);
    assert.deepEqual(rows, [{ matches: true, found: true }]);
  });

  await transaction("a giant span cannot break the generated tsvector column", async () => {
    const giant = Array.from({ length: 40000 }, (_, i) => `w${i}x${i % 97}`).join(" ").slice(0, 400000);
    const rows = await sql(insert + " returning fts is not null as present", await insertEpisode(giant), giant, giant.length);
    assert.deepEqual(rows, [{ present: true }]);
  });
});
