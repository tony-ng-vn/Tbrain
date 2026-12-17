import { rankSessions } from "./bm25.mjs";
// Use only the public cleaned S release in a newly created loopback database.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { searchArchive } from "../../scripts/lib/tbrain-store.mjs";

const bytes = readFileSync(process.argv[2]);
const digest = createHash("sha256").update(bytes).digest("hex");
assert.equal(digest, "d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442");
const cases = JSON.parse(bytes).filter(row => !row.question_id.endsWith("_abs"));
assert.equal(cases.length, 470);
const { client, close } = await createTbrainTestDatabase();
try {
  await client.query("set search_path=brain_dev,public");
  // Rebuild each tiny history independently. No typo or vector queries here.
  await client.query("drop index brain_dev.evidence_quote_trgm_idx");
  const source = "00000000-0000-4000-8000-000000000001";
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'benchmark','LongMemEval')",[source]);
  for (const row of cases) {
    const sessions = row.haystack_sessions.map(turns => turns.map(t => t.content).join("\n"));
    const ids = row.haystack_session_ids;
    assert.ok(row.answer_session_ids.length && row.answer_session_ids.every(id => ids.includes(id)));
    await client.query("begin");
    try {
      // Opaque, deterministic IDs. Only the question and history text enter search.
      await client.query(`with sessions as (
        insert into brain_dev.episodes(id,source_id,raw)
        select md5(n::text)::uuid,$1,content from unnest($2::text[]) with ordinality h(content,n)
        returning id, raw)
        insert into brain_dev.evidence(id,episode_id,quote,start_offset,end_offset)
        select id,id,raw,0,length(raw) from sessions`,[source,sessions]);
      const alternatives = [...new Set(row.question.match(/[\p{L}\p{N}]+/gu) ?? [])].slice(0,24).join(" OR ");
      const record = { ...rankSessions(row.question, row.haystack_sessions), id: row.question_id, type: row.question_type, gold: row.answer_session_ids.map(id => ids.indexOf(id)) };
      const positions = new Map(ids.map((_,i) => [createHash("md5").update(String(i+1)).digest("hex"),i]));
      for (const [mode,query] of [["literal", row.question],["anyTerm",alternatives]]) {
        const result = await searchArchive(client,"brain_dev",{query,limit:10});
        record[mode] = result.hits.map(hit => {
          const pos = positions.get(hit.id.replaceAll("-",""));
          assert.equal(hit.text, sessions[pos].slice(0,4000));
          assert.equal(hit.read.arguments.id,hit.id);
          return pos;
        });
      }
      console.log(JSON.stringify(record));
    } finally { await client.query("rollback"); }
  }
} finally { await close(); }
