// Direct comparison with the public message rankings. Keep each
// persona separate. No answers, task types or labels go into the database.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { exploreArchive } from "../../scripts/lib/archive-explore.mjs";
import { readEvidence, searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";

const [dir,sample,extra]=process.argv.slice(2);
assert.ok(extra===undefined || extra==="--remaining" || extra==="--cited" || extra==="--budget" || extra==="--relative");
const part=["published","second","third","fourth","fifth","sixth","seventh","eighth","ninth","tenth"].indexOf(sample);
assert.ok(dir && part>=0);
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
function verified(file,expected) {
  const bytes=readFileSync(join(dir,file));
  assert.equal(hash(bytes),expected,file);
  return JSON.parse(bytes);
}
const files=JSON.parse(readFileSync(new URL("./data/convomem-files.json",import.meta.url)));
const reference=part ? null : verified("convomem-525-retrieval.json",files.report).perQuestion;
const text=m=>m.speaker+": "+m.text;
const cases=[];
for (const [category,digest] of Object.entries(files.samples[part].files)) {
  const data=verified(part+"-"+category+".json",digest);
  for (const {question,conversations,message_evidences} of data.evidence_items) {
    const wanted=new Set(message_evidences.map(text));
    const ids=[],gold=[];
    for (const c of conversations) for (const m of c.messages) {
      if (wanted.has(text(m))) gold.push(ids.length);
      ids.push(c.id+":"+ids.length);
    }
    const index=cases.length;
    let reported;
    if (reference) {
      const row=reference[index];
      assert.equal(row.category,category+"_evidence");
      assert.deepEqual(row.relevantIds,gold.map(i=>ids[i]));
      reported=row.retrievedIds.map(id=>ids.indexOf(id));
      assert.ok(reported.every(i=>i>=0));
    }
    cases.push({index,category,question,conversations,gold,reported,size:ids.length});
  }
}
assert.equal(cases.length,[525,522,515,514,517,522,513,497,504,516][part]);
assert.equal(cases.filter(c=>c.gold.length).length,[387,378,414,390,395,394,395,378,411,377][part]);

function uuid(label) {
  const h=hash(label);
  return [h.slice(0,8),h.slice(8,12),"4"+h.slice(13,16),"8"+h.slice(17,20),h.slice(20,32)].join("-");
}
const source=uuid("source");
async function seed(client,conversations,sourceId=source,slot) {
  // Distinguish up to eight simultaneous corpora in the low UUID digit.
  const scoped=label=>slot===undefined ? uuid(label) : uuid(label).slice(0,-1)+slot;
  const passages=[],sessions=[];
  for (const [i,c] of conversations.entries()) {
    const id=scoped("conversation-"+i);
    sessions.push({id,raw:c.messages.map(text).join("\n")});
    let pos=0;
    for (const m of c.messages) {
      const quote=text(m);
      const speaker=m.speaker==="User" ? "tony" : "assistant";
      assert.ok(["User","Assistant"].includes(m.speaker));
      passages.push({id:scoped(i+":"+pos),episode:id,speaker,quote,pos,stop:pos+quote.length});
      pos+=quote.length+1;
    }
  }
  await client.query(`insert into brain_dev.episodes(id,source_id,raw)
    select id,$1,raw from jsonb_to_recordset($2) x(id uuid,raw text)`,[sourceId,JSON.stringify(sessions)]);
  await client.query(`insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset)
    select id,episode,quote,speaker,pos,stop from jsonb_to_recordset($1)
      x(id uuid,episode uuid,quote text,speaker text,pos int,stop int)`,[JSON.stringify(passages)]);
  return passages;
}

// Open both rankings in one snapshot without giving the engine gold labels.
async function citedRankings(client,passages,query) {
  const request={query,source_id:source,limit:10};
  const result=await exploreArchive(client,"brain_dev",{view:"cited",text_limit:3200,
    searches:[{...request,mode:"episodes",per_episode:5},{...request,mode:"messages"}]});
  return result.pages.map(page=>{
    const ranks=page.matches.map(j=>{
      const hit=result.passages[j];
      const i=passages.findIndex(p=>p.id===hit.id);
      assert.ok(i>=0);
      const p=passages[i],episode=result.episodes[hit.episode];
      assert.equal(episode.episode_id,p.episode);
      assert.equal(episode.source.id,source);
      assert.equal(hit.speaker,p.speaker);
      assert.equal(hit.start_offset,p.pos);
      assert.equal(hit.end_offset,p.stop);
      assert.equal(hit.text,p.quote.slice(hit.text_offset,hit.text_offset+3200));
      return i;
    });
    assert.equal(new Set(ranks).size,ranks.length);
    return ranks;
  });
}

async function search(client,passages,query,options) {
  const result=await searchArchive(client,"brain_dev",{query,source_id:source,limit:10,...options});
  const ranks=[];
  for (const hit of result.hits) {
    const i=passages.findIndex(p=>p.id===hit.id);
    assert.ok(i>=0 && !ranks.includes(i));
    assert.equal(hit.episode_id,passages[i].episode);
    assert.equal(hit.text,passages[i].quote.slice(0,4000));
    const {evidence}=await readEvidence(client,"brain_dev",{...hit.read.arguments,context:0,text_limit:4000});
    assert.equal(evidence.id,hit.id);
    assert.equal(evidence.text,hit.text);
    assert.equal(hit.read.arguments.id,hit.id);
    ranks.push(i);
  }
  if (result.next_offset!==null) assert.equal(result.next_offset,10);
  return ranks;
}

// Keep search hits first. Only evaluate additional IDs after all ranked
// matches, in the order the context budget is spent. Reopen each one.
async function remaining(client,passages,query,messages) {
  const {hits}=await searchArchive(client,"brain_dev",
    {query,source_id:source,mode:"messages",limit:10,context:3,context_limit:"remaining"});
  assert.deepEqual(hits.map(h=>h.id),messages.map(i=>passages[i].id));
  const neighbors=[];
  for (const hit of hits) {
    const around=[...hit.before??[],...hit.after??[]];
    const distance=h=>Math.abs(h.relative_position);
    around.sort((a,b)=>distance(a)-distance(b)||a.relative_position-b.relative_position);
    for (const item of around) {
      const i=passages.findIndex(p=>p.id===item.id);
      assert.ok(i>=0 && !messages.includes(i) && !neighbors.includes(i));
      assert.equal(passages[i].episode,hit.episode_id);
      assert.equal(passages[i].quote.startsWith(item.text),true);
      const {evidence}=await readEvidence(client,"brain_dev",{...item.read.arguments,text_limit:4000});
      assert.equal(evidence.id,item.id);
      assert.equal(evidence.text,passages[i].quote.slice(0,4000));
      neighbors.push(i);
    }
  }
  assert.ok(messages.length+neighbors.length<=10);
  return neighbors;
}

const {client,close}=await createTbrainTestDatabase();
try {
  await client.query("set search_path=brain_dev,public");
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Benchmark')",[source]);
  if (extra==="--relative") {
    const {relativePages}=await import("./relative-pages.mjs");
    await relativePages(client,cases.filter(r=>r.gold.length),seed,sample,source);
  } else if (extra==="--budget") {
    const {replayBudget}=await import("./hit-budget.mjs");
    await replayBudget(client,cases.filter(r=>r.gold.length),async (conversations,i)=>{
      const id=uuid("scope-"+i);
      await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session',$2)",[id,'Benchmark '+i]);
      return {source:id,passages:await seed(client,conversations,id,i)};
    },sample);
  } else for (const {index,category,question,conversations,gold,reported,size} of cases) {
    if (!gold.length) continue;
    await client.query("begin");
    try {
      const passages=await seed(client,conversations);
      const [episodes,messages]=extra==="--cited" ? await citedRankings(client,passages,question)
        : [await search(client,passages,question,{mode:"episodes",per_episode:5}),
          await search(client,passages,question,{mode:"messages"})];
      const neighbors=extra==="--remaining" ? await remaining(client,passages,question,messages) : undefined;
      console.log(JSON.stringify({index,category,size,gold,reported,episodes,messages,neighbors}));
    } finally { await client.query("rollback"); }
  }
} finally { await close(); }
