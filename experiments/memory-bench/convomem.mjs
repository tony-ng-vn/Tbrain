// Direct comparison with the public message rankings. Keep each
// persona separate. No answers, task types or labels go into the database.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { embedDocuments, WEIGHTS_DTYPE } from "../../scripts/lib/embeddings.mjs";
import { readEvidence, searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";

const [dir,sample,flag]=process.argv.slice(2);
assert.ok(!flag || flag==="--brief" || flag==="--check-brief");
const part=["published","second","third","fourth","fifth"].indexOf(sample);
assert.ok(dir && part>=0);
assert.equal(WEIGHTS_DTYPE,"q8");
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
function verified(file,expected) {
  const bytes=readFileSync(join(dir,file));
  assert.equal(hash(bytes),expected,file);
  return JSON.parse(bytes);
}
const files=JSON.parse(readFileSync(new URL("data/convomem-files.json",import.meta.url)));
const reference=part ? null : verified("convomem-525-retrieval.json",files.report).perQuestion;
const text=m=>m.speaker+": "+m.text;
const cases=[];
const distinct=new Set();
for (const [category,digest] of Object.entries(files.samples[part].files)) {
  const data=verified(part+"-"+category+".json",digest);
  for (const {question,conversations,message_evidences} of data.evidence_items) {
    const wanted=new Set(message_evidences.map(text));
    const ids=[],gold=[];
    for (const c of conversations) for (const m of c.messages) {
      if (wanted.has(text(m))) gold.push(ids.length);
      ids.push(c.id+":"+ids.length);
      distinct.add(text(m));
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
assert.equal(cases.length,[525,522,515,514,517][part]);
assert.equal(cases.filter(c=>c.gold.length).length,[387,378,414,390,395][part]);

// Reuse the saved shortlist to test the generic-speaker fallback. No
// model calls or new retrieval scores are needed for this check.
if (flag==="--check-brief") {
  const {rerankBrief}=await import("../../scripts/lib/archive-rerank.mjs");
  const {load}=await import("./score.mjs");
  const rankings=load("brief-updates").filter(([name])=>name===sample);
  const selected=cases.filter(c=>c.gold.length);
  assert.equal(rankings.length,selected.length);
  for (const [i,[,index,count,order]] of rankings.entries()) {
    const {question,conversations,index:expected}=selected[i];
    assert.equal(index,expected);
    const messages=conversations.flatMap(c=>c.messages);
    const rows=order.map(id=>{
      const m=messages[id];
      assert.ok(["User","Assistant"].includes(m.speaker));
      return {id,quote:text(m),speaker:m.speaker==="User"?"tony":"assistant",gap:0};
    });
    const page={rows,firstPageSize:count===rows.length?null:count};
    const result=await rerankBrief(page,question,()=>assert.fail("unexpected scoring request"));
    assert.deepEqual(result.rows.map(row=>row.id),order);
    assert.equal(result.firstPageSize??rows.length,count);
  }
  console.log(JSON.stringify({sample,unchanged:selected.length}));
  process.exit(0);
}

// Fixed batch membership matters for quantized inference.
const docs=[...distinct].sort((a,b)=>a.length-b.length);
const vectors=new Map();
for (let i=0;i<docs.length;i+=8) {
  const batch=docs.slice(i,i+8);
  const encoded=await embedDocuments(batch);
  batch.forEach((s,j)=>vectors.set(s,JSON.stringify(Array.from(Float32Array.from(encoded[j])))));
}

function uuid(label) {
  const h=hash(label);
  return [h.slice(0,8),h.slice(8,12),"4"+h.slice(13,16),"8"+h.slice(17,20),h.slice(20,32)].join("-");
}
const source=uuid("source");
async function seed(client,conversations) {
  const passages=[],sessions=[];
  for (const [i,c] of conversations.entries()) {
    const id=uuid("conversation-"+i);
    sessions.push({id,raw:c.messages.map(text).join("\n")});
    let pos=0;
    for (const m of c.messages) {
      const quote=text(m);
      const speaker=m.speaker==="User" ? "tony" : "assistant";
      assert.ok(["User","Assistant"].includes(m.speaker));
      passages.push({id:uuid(i+":"+pos),episode:id,speaker,quote,pos,stop:pos+quote.length,embedding:vectors.get(quote)});
      pos+=quote.length+1;
    }
  }
  await client.query(`insert into brain_dev.episodes(id,source_id,raw)
    select id,$1,raw from jsonb_to_recordset($2) x(id uuid,raw text)`,[source,JSON.stringify(sessions)]);
  await client.query(`insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset,embedding)
    select id,episode,quote,speaker,pos,stop,embedding::vector from jsonb_to_recordset($1)
      x(id uuid,episode uuid,quote text,speaker text,pos int,stop int,embedding text)`,[JSON.stringify(passages)]);
  return passages;
}

async function search(client,passages,query,options) {
  const result=await searchArchive(client,"brain_dev",{query,source_id:source,limit:10,...options});
  const ranks=[];
  for (const hit of result.hits) {
    const i=passages.findIndex(p=>p.id===hit.id);
    assert.ok(i>=0 && !ranks.includes(i));
    assert.equal(hit.episode_id,passages[i].episode);
    assert.equal(hit.text,passages[i].quote);
    assert.equal(hit.read.arguments.id,hit.id);
    const {evidence}=await readEvidence(client,"brain_dev",{...hit.read.arguments,context:0,text_limit:4000});
    assert.equal(evidence.text,hit.text);
    ranks.push(i);
  }
  if (result.next_offset!==null) assert.equal(result.next_offset,(options.offset??0)+ranks.length);
  return {ranks,next:result.next_offset};
}

const {client,close}=await createTbrainTestDatabase();
try {
  await client.query("set search_path=brain_dev,public");
  await client.query("drop index brain_dev.evidence_embedding_idx");
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Benchmark')",[source]);
  for (const {index,category,question,conversations,gold,reported,size} of cases) {
    if (!gold.length) continue;
    await client.query("begin");
    try {
      const passages=await seed(client,conversations);
      const {ranks:hybrid}=await search(client,passages,question,{mode:"hybrid",per_episode:12});
      const {ranks:reranked}=await search(client,passages,question,{mode:"hybrid",per_episode:12,rerank:true});
      const {ranks:direct}=await search(client,passages,question,{mode:"passages"});
      const row={index,category,size,gold,reported,hybrid,reranked,direct};
      if (flag==="--brief") {
        const options={mode:"passages",brief:true};
        const {ranks,next}=await search(client,passages,question,options);
        const five=await search(client,passages,question,{...options,limit:5});
        assert.deepEqual(five.ranks,ranks.slice(0,5));
        const continued=[...ranks];
        if (next!==null && ranks.length<10) {
          assert.ok(next>0);
          const more=await search(client,passages,question,{...options,offset:next,limit:10-next});
          continued.push(...more.ranks);
        }
        assert.equal(continued.length,direct.length);
        assert.deepEqual(new Set(continued),new Set(direct));
        Object.assign(row,{brief:ranks,continued});
      }
      console.log(JSON.stringify(row));
    } finally { await client.query("rollback"); }
  }
} finally { await close(); }
