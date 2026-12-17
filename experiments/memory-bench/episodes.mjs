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

// The complete context supplies a distance-only control for exactly the
// same number of neighbors. Some source turns can be empty or truncated.
async function measureFocus(client,row,byId) {
  const input={mode:"blend",contextual:true,query:row.question,limit:5};
  const wide=await searchArchive(client,"brain_dev",{...input,context:12});
  const small=await searchArchive(client,"brain_dev",{...input,focus:4});
  assert.equal(wide.hits.length,small.hits.length);
  const hits=wide.hits.map(({before,after,...anchor},i)=>{
    const {before:left,after:right,omitted_neighbors,...hit}=small.hits[i];
    assert.deepEqual(hit,anchor);
    const source=byId.get(hit.id);
    assert.equal(hit.text,source.content.slice(0,4000));
    const group=[...before,anchor,...after];
    const selected=[...left,...right].map(({relative_position,...v})=>{
      assert.deepEqual(v,group[before.length+relative_position]);
      return relative_position;
    });
    assert.equal(selected.length+omitted_neighbors,group.length-1);
    const ordinals=group.map(v=>{
      const p=byId.get(v.id);
      assert.equal(v.episode_id,source.episode);
      assert.equal(p.i,source.i);
      if (v.id!==anchor.id) assert.equal(v.text,Array.from(p.content).slice(0,512).join(""));
      assert.equal(v.read.arguments.id,p.id);
      return p.ordinal;
    });
    return [source.i,before.length,ordinals,selected,group.flatMap((v,j)=>v.text_truncated?[j]:[])];
  });
  return {id:row.question_id,hits};
}

const bytes = readFileSync(process.argv[2]);
assert.equal(createHash("sha256").update(bytes).digest("hex"),
  "d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442");
const cases = JSON.parse(bytes).filter(row => !row.question_id.endsWith("_abs"));
assert.equal(cases.length,470);
const direct = process.argv.includes("--passages");
const brief = process.argv.includes("--brief");
if (brief) assert.deepEqual(process.argv.slice(3),["--all-users","--passages","--brief"]);
else if (direct) assert.deepEqual(process.argv.slice(3),["--all-users","--passages"]);
const allUsers = process.argv.includes("--all-users");
const sessionsOnly = process.argv.includes("--rerank-sessions");
const rerank = sessionsOnly || allUsers || process.argv.includes("--rerank");
const deep = process.argv.includes("--deep");
if (deep) assert.ok(rerank && !sessionsOnly && process.argv.slice(3).every(s=>["--deep","--rerank","--all-users"].includes(s)));
const per_episode = deep ? 12 : sessionsOnly ? 1 : rerank || process.argv.includes("--five") ? 5 : 3;
const multiple = !sessionsOnly && (process.argv.includes("--multiple") || per_episode>=5);
const turnsOnly = sessionsOnly || multiple || process.argv.includes("--turns");
const stdio = process.argv.includes("--stdio");
if (stdio) assert.deepEqual(process.argv.slice(3),["--stdio"]);
const focus = process.argv.includes("--focus");
if (focus) assert.deepEqual(process.argv.slice(3),["--all-users","--focus"]);
const deepBlend = process.argv.includes("--deep-blend");
const combined = deepBlend || process.argv.includes("--combined");
const contextual = combined || process.argv.includes("--contextual");
const blend = contextual || process.argv.includes("--blend");
const wide = blend || process.argv.includes("--wide");
if (wide) assert.ok(process.argv.slice(3).every(s=>s===(deepBlend?"--deep-blend":combined?"--combined":contextual?"--contextual":blend?"--blend":"--wide") || s==="--all-users"));
const hybrid = wide || stdio || turnsOnly || process.argv.includes("--hybrid");
const modes = hybrid ? ["episodes","hybrid"] : ["literal","episodes"];
const runs = direct ? [{mode:"passages",messages:true}] : turnsOnly && (sessionsOnly || !allUsers) ? [] : modes.map(mode=>({mode}));
if (turnsOnly && !direct) runs.push({mode:"hybrid",messages:true,ranked:sessionsOnly || multiple});
const vectors = hybrid ? await (await import("./hybrid-fixture.mjs")).prepare(cases,allUsers) : null;
const bench = stdio ? await (await import("./stdio-search.mjs")).stdioSearch(cases) : null;
const { client, close } = bench ?? await createTbrainTestDatabase();
try {
  await client.query("set search_path=brain_dev,public");
  await client.query("drop index brain_dev.evidence_quote_trgm_idx");
  // Rolled-back HNSW entries can consume the next history's neighbor budget.
  // Score these small isolated histories exactly. Test ANN separately at scale.
  if (hybrid && !process.argv.includes("--ann")) await client.query("drop index brain_dev.evidence_embedding_idx");
  const source = "00000000-0000-4000-8000-000000000001";
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Benchmark')",[source]);
  for (const row of bench?.cases ?? cases) {
    const sessions = row.haystack_sessions;
    const episodeIds = sessions.map((_,i)=>uuid("episode-"+i));
    const passages = [];
    let indexed = 0;
    for (const [i,turns] of sessions.entries()) {
      let start = 0;
      const opening = hybrid && !allUsers && turns.find(t=>t.role==="user" && t.content.trim());
      for (const [ordinal,turn] of turns.entries()) {
        const {role,content} = turn;
        const index = allUsers ? role==="user" : turn===opening;
        if (content.trim()) {
          if (index) indexed++;
          passages.push({
            i,ordinal,id:uuid(i+":"+start),episode:episodeIds[i],start,content,
            embedding:index?vectors(content):null,speaker:role==="user"?"tony":role,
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
      await client.query(`insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset,embedding)
        select id,episode,content,speaker,pos,stop,embedding::vector
        from jsonb_to_recordset($1) h(id uuid,episode uuid,pos int,stop int,content text,speaker text,embedding text)`,
      [JSON.stringify(passages.map(({start,...rest})=>({...rest,pos:start,stop:start+rest.content.length})))]);
      const byId = new Map(passages.map(p=>[p.id,p]));
      if (focus) {
        console.log(JSON.stringify(await measureFocus(client,row,byId)));
        continue;
      }
      if (wide) {
        const { measureWide } = await import("./wide.mjs");
        console.log(JSON.stringify(await measureWide(client,row,byId,blend,contextual,combined,deepBlend)));
        continue;
      }
      if (bench) {
        console.log(JSON.stringify(await bench.measure(row,byId)));
        continue;
      }
      const result = {};
      const citations = [];
      for (const {mode,messages,ranked} of runs) {
        const query = mode==="literal" ? episodeTerms(row.question).join(" OR ") : row.question;
        const depth = direct ? 10 : ranked && multiple ? 50 : mode==="literal" ? 10 : 20;
        const order = [];
        let offset = 0;
        do {
          const limit = Math.min(20,depth-order.length);
          const page = await searchArchive(client,"brain_dev",{query,mode,limit,offset,
            ...(brief ? {brief} : {}),
            ...(ranked ? {per_episode,rerank} : {})});
          if (brief) assert.equal(page.hits.length,depth);
          if (ranked && offset===0) {
            const five = await searchArchive(client,"brain_dev",{query,mode,limit:5,per_episode,rerank});
            assert.deepEqual(five.hits,page.hits.slice(0,5));
          }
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
            if (messages) citations.push([passage.i,passage.ordinal]);
            order.push(passage.i);
          }
          offset = page.next_offset;
        } while (offset!==null && (ranked || direct ? order.length : new Set(order).size)<depth);
        if (!messages) result[mode] = order.slice(0,depth);
        if (mode==="literal") result.distinct = [...new Set(order)].slice(0,10);
      }
      const id = row.question_id;
      const split = createHash("sha256").update(id).digest()[0]<128 ? "dev" : "reserved";
      if (turnsOnly) {
        const supporting = sessions.flatMap((turns,i)=>turns.flatMap((turn,j)=>turn.has_answer===true?[[i,j]]:[]));
        assert.ok(supporting.length);
        if (direct || sessionsOnly || !allUsers) {
          console.log(JSON.stringify({id,supporting,citations}));
          continue;
        }
        Object.assign(result,{supporting,citations});
      }
      assert.equal(new Set(result.episodes).size,result.episodes.length);
      if (hybrid) {
        assert.equal(new Set(result.hybrid).size,result.hybrid.length);
        if (result.episodes.length) assert.equal(result.hybrid[0],result.episodes[0]);
        result.indexed = indexed;
        result.passages = passages.length;
      }
      const gold = row.answer_session_ids.map(key=>row.haystack_session_ids.indexOf(key));
      assert.ok(gold.length && gold.every(i=>i>=0));
      console.log(JSON.stringify({id,split,gold,...result}));
    } finally { if (!bench) await client.query("rollback"); }
  }
} finally { await close(); }
