// Score the real reader with one passage per turn. Labels are used only after search.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { readEvidence, searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { selectionTrial } from "./selection.mjs";
import { pathToFileURL } from "node:url";
import { compareDepth, summarizeQuestions } from "./deep-pages.mjs";
import { openingTrial } from "./opening.mjs";
import { refine } from "./refine.mjs";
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
const retry=process.argv[3]==="--retry";
const refinement=retry || process.argv[3]==="--refine";
// Replay a follow-up using only the first unassisted result, never a gold session.
const follow=process.argv[3]==="--follow";
const first=follow && new Map(readFileSync(new URL("./data/episodes.jsonl",import.meta.url),"utf8").trim().split("\n")
  .map(line=>{const r=JSON.parse(line);return [r.id,r.episodes[0]];}));
const deep=process.argv[3]==="--deep";
const measurements=[];
const opening=process.argv[3]==="--opening";
const selection=process.argv[3]==="--selection";
const agent=selection || opening || deep || retry || process.argv[3]==="--agent-hints";
const expanded=agent || process.argv[3]==="--hints";
const alternatives=agent ? JSON.parse(readFileSync(new URL("./data/agent-hints.json",import.meta.url))) : {};
assert.equal(process.argv.length,selection ? 5 : expanded || follow || refinement ? 4 : 3);
const control=selection && (await import(pathToFileURL(process.argv[4]+"/scripts/lib/archive-explore.mjs"))).exploreArchive;
// This frozen vocabulary is a stand-in for agent input, never a product default.
const vocabulary=expanded ? Object.entries(JSON.parse(readFileSync(new URL("./data/episode-hints.json",import.meta.url))))
  .map(([pattern,words])=>[new RegExp("\\b("+pattern+")\\b","i"),words]) : [];
const { client, close } = await createTbrainTestDatabase();
try {
  await client.query("set search_path=brain_dev,public");
  await client.query("drop index brain_dev.evidence_quote_trgm_idx");
  const source = "00000000-0000-4000-8000-000000000001";
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Benchmark')",[source]);
  for (const [caseIndex,row] of cases.entries()) {
    const index=follow && first.get(row.question_id);
    const sessions = !follow ? row.haystack_sessions : index===undefined ? [] : [row.haystack_sessions[index]];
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
      const id = row.question_id;
      const split = createHash("sha256").update(id).digest()[0]<128 ? "dev" : "reserved";
      const hints=agent && split==="reserved" ? alternatives[id] : vocabulary.filter(([pattern])=>pattern.test(row.question)).map(([,words])=>words).join(" ");
      if (selection) {
        const search={mode:"episodes",query:row.question,...(hints && {hints}),limit:15};
        const result=await selectionTrial(client,byId,search,control,caseIndex);
        console.log(JSON.stringify({id,split,...result}));
        continue;
      }
      if (opening) {
        await openingTrial(client,byId,source,row,split,hints);
        continue;
      }
      if (deep) {
        const search={mode:"episodes",query:row.question,...(hints && {hints})};
        const pair=await compareDepth(client,search,measurements.length,async hit=>{
          const p=byId.get(hit.id);
          assert.equal(hit.episode_id,p.episode);
          assert.equal(hit.speaker,p.speaker);
          assert.equal(hit.text,p.content.slice(hit.text_offset,hit.text_offset+hit.text.length));
          const {evidence}=await readEvidence(client,"brain_dev",{id:hit.id,text_offset:hit.text_offset,context:0,text_limit:180});
          assert.equal(evidence.id,hit.id);
          assert.equal(evidence.role,hit.role);
          assert.equal(evidence.episode_id,hit.episode_id);
          assert.equal(evidence.text,hit.text);
          return p.i;
        });
        const gold=row.answer_session_ids.map(key=>row.haystack_session_ids.indexOf(key));
        assert.ok(gold.every(i=>i>=0));
        assert.equal(new Set(pair.positions).size,pair.positions.length);
        measurements.push({id,split,gold,...pair});
        continue;
      }
      if (refinement) {
        const ranks=await refine(client,byId,row.question,retry ? {hints} : null);
        const gold=row.answer_session_ids.map(key=>row.haystack_session_ids.indexOf(key));
        console.log(JSON.stringify({id,split,gold,...ranks}));
        continue;
      }
      if (follow) {
        result.id=id;
        for (const mode of ["messages","episodes"]) {
          const {hits}=sessions.length ? await searchArchive(client,"brain_dev",{
            mode,query:row.question,episode_id:episodeIds[0],limit:5,...(mode==="episodes"?{per_episode:5}:{})
          }) : {hits:[]};
          result[mode]=[];
          for (const hit of hits) {
            const passage=byId.get(hit.id);
            assert.equal(hit.episode_id,passage.episode);
            const {evidence}=await readEvidence(client,"brain_dev",{...hit.read.arguments,context:0,text_limit:4000});
            assert.equal(evidence.text,passage.content.slice(0,4000));
            assert.equal(evidence.role,passage.speaker==="tony"?"user":passage.speaker);
            result[mode].push(passage.ordinal);
          }
        }
        result.answers=(sessions[0]??[]).flatMap((turn,i)=>turn.has_answer?[i]:[]);
        console.log(JSON.stringify(result));
        continue;
      }
      const arms=expanded ? ["episodes",...(hints ? ["appended","hinted"] : [])] : ["literal","episodes"];
      for (const arm of arms) {
        const mode = arm==="literal" ? "literal" : "episodes";
        const query = mode==="literal" ? episodeTerms(row.question).join(" OR ")
          : arm==="appended" ? row.question+" "+hints : row.question;
        const depth = mode==="literal" || expanded ? 10 : 20;
        const order = [];
        let offset = 0;
        do {
          const limit = depth;
          const page = await searchArchive(client,"brain_dev",{query,mode,limit,offset,...(arm==="hinted"?{hints}:{})});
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
        result[arm] = order.slice(0,depth);
        if (mode==="episodes") assert.equal(new Set(order).size,order.length);
        if (mode==="literal") result.distinct = [...new Set(order)].slice(0,10);
      }
      const gold = row.answer_session_ids.map(key=>row.haystack_session_ids.indexOf(key));
      assert.ok(gold.length && gold.every(i=>i>=0));
      console.log(JSON.stringify({id,split,gold,...result}));
    } finally { await client.query("rollback"); }
  }
} finally { await close(); }

if (deep) summarizeQuestions(measurements);
