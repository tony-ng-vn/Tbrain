// Score the real reader with one passage per turn. Labels are used only after search.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { readEvidence, searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { episodeTerms } from "../../scripts/lib/episode-search.mjs";

// Keep synthetic IDs stable across runs and valid for the read_evidence API.
function uuid(label) {
  const hex = createHash("sha256").update(label).digest("hex");
  return [hex.slice(0,8),hex.slice(8,12),"4"+hex.slice(13,16),"8"+hex.slice(17,20),hex.slice(20,32)].join("-");
}

const bytes = readFileSync(process.argv[2]);
assert.equal(createHash("sha256").update(bytes).digest("hex"),
  "d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442");
const cases = JSON.parse(bytes).filter(row => !row.question_id.endsWith("_abs"));
assert.equal(cases.length,470);
assert.equal(process.argv.length,3);
const { client, close } = await createTbrainTestDatabase();
try {
  await client.query("set search_path=brain_dev,public");
  await client.query("drop index brain_dev.evidence_quote_trgm_idx");
  const source = "00000000-0000-4000-8000-000000000001";
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Benchmark')",[source]);
  for (const row of cases) {
    const sessions = row.haystack_sessions;
    const episodeIds = sessions.map((_,i)=>uuid("episode-"+i));
    const passages = [];
    for (const [i,turns] of sessions.entries()) {
      let start = 0;
      for (const [ordinal,turn] of turns.entries()) {
        const {role,content} = turn;
        if (content.trim()) {
          passages.push({
            i,ordinal,id:uuid(i+":"+start),episode:episodeIds[i],start,content,
            speaker:role==="user"?"tony":role,
          });
        }
        start += content.length + 1;
      }
    }
    await client.query("begin");
    try {
      await client.query(`insert into brain_dev.episodes(id,source_id,raw)
        select id,$1,content from unnest($2::uuid[],$3::text[]) h(id,content)`,
      [source,episodeIds,sessions.map(turns=>turns.map(t=>t.content).join("\n"))]);
      await client.query(`insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset)
        select id,episode,content,speaker,pos,stop
        from jsonb_to_recordset($1) h(id uuid,episode uuid,pos int,stop int,content text,speaker text)`,
      [JSON.stringify(passages.map(({start,...rest})=>({...rest,pos:start,stop:start+rest.content.length})))]);
      const byId = new Map(passages.map(p=>[p.id,p]));
      const result = {};
      for (const mode of ["literal","episodes"]) {
        const query = mode==="literal" ? episodeTerms(row.question).join(" OR ") : row.question;
        const depth = mode==="literal" ? 10 : 20;
        const order = [];
        let offset = 0;
        do {
          const limit = depth;
          const page = await searchArchive(client,"brain_dev",{query,mode,limit,offset});
          for (const hit of page.hits) {
            const passage = byId.get(hit.id);
            assert.equal(hit.read.arguments.id,hit.id);
            assert.equal(hit.episode_id,passage.episode);
            assert.equal(hit.role,passage.speaker==="tony"?"user":passage.speaker);
            assert.equal(hit.text,passage.content.slice(0,4000));
            if (mode!=="literal") {
              const read = await readEvidence(client,"brain_dev",{...hit.read.arguments,context:0,text_limit:4000});
              assert.equal(read.evidence.text,hit.text);
              assert.equal(read.evidence.role,hit.role);
            }
            order.push(passage.i);
          }
          offset = page.next_offset;
        } while (offset!==null && new Set(order).size<depth);
        result[mode] = order.slice(0,depth);
        if (mode==="literal") result.distinct = [...new Set(order)].slice(0,10);
      }
      const id = row.question_id;
      const split = createHash("sha256").update(id).digest()[0]<128 ? "dev" : "reserved";
      assert.equal(new Set(result.episodes).size,result.episodes.length);
      const gold = row.answer_session_ids.map(key=>row.haystack_session_ids.indexOf(key));
      assert.ok(gold.length && gold.every(i=>i>=0));
      console.log(JSON.stringify({id,split,gold,...result}));
    } finally { await client.query("rollback"); }
  }
} finally { await close(); }
