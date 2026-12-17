// Measure both modes on one isolated public conversation at a time.
// Only speaker names and turn text are searchable. Score after retrieval.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { readEvidence, searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { embedDocuments, embedQueryCached, WEIGHTS_DTYPE } from "../../scripts/lib/embeddings.mjs";

function uuid(label) {
  const hex=createHash("sha256").update(label).digest("hex");
  return [hex.slice(0,8),hex.slice(8,12),"4"+hex.slice(13,16),"8"+hex.slice(17,20),hex.slice(20,32)].join("-");
}

async function seed(client,index,conversation) {
  const source=uuid("source-"+index);
  const sessions=[],passages=[];
  for (const key of Object.keys(conversation).filter(k=>/^session_\d+$/.test(k))) {
    const i=Number(key.slice(8)),id=uuid("episode-"+i);
    const texts=conversation[key].map(t=>t.speaker+": "+(t.text||""));
    sessions.push({id,raw:texts.join("\n")});
    let pos=0;
    for (const [j,text] of texts.entries()) {
      passages.push({i,j,id:uuid(i+":"+pos),episode:id,text,pos,stop:pos+text.length,speaker:conversation[key][j].speaker});
      pos+=text.length+1;
    }
  }
  // Batch composition can affect quantized inference.
  const sorted=passages.slice().sort((a,b)=>a.text.length-b.text.length || a.i-b.i);
  for (let i=0;i<sorted.length;i+=8) {
    const batch=sorted.slice(i,i+8);
    const vectors=await embedDocuments(batch.map(p=>p.text));
    batch.forEach((p,j)=>p.embedding=JSON.stringify(Array.from(Float32Array.from(vectors[j]))));
  }
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','LoCoMo')",[source]);
  await client.query("insert into brain_dev.episodes(id,source_id,raw) select id,$1,raw from jsonb_to_recordset($2) x(id uuid,raw text)",[source,JSON.stringify(sessions)]);
  await client.query(`insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset,embedding)
    select id,episode,text,speaker,pos,stop,embedding::vector from jsonb_to_recordset($1)
      x(id uuid,episode uuid,text text,speaker text,pos int,stop int,embedding text)`,[JSON.stringify(passages)]);
  return new Map(passages.map(p=>[p.id,p]));
}

// Verify the exact messages that reached the reader, then score their
// identifiers. Never index question labels or conversation turn numbers.
async function windows(client,known,index,conversation,qa) {
  const turns=new Map();
  for (const p of known.values()) {
    const id=conversation["session_"+p.i][p.j].dia_id;
    assert.ok(!turns.has(id));
    turns.set(id,p);
  }
  for (const [q,{question,evidence}] of qa.entries()) {
    const page=await searchArchive(client,"brain_dev",{
      mode:"blend",query:question,contextual:true,context:12,limit:5,
    });
    const hits=page.hits.map(hit=>{
      const {i,j}=known.get(hit.id);
      const length=conversation["session_"+i].length;
      assert.equal(hit.before.length,Math.min(j,12));
      assert.equal(hit.after.length,Math.min(length-j-1,12));
      const messages=[...hit.before,hit,...hit.after];
      for (const [k,message] of messages.entries()) {
        const source=known.get(message.id);
        assert.deepEqual([source.i,source.j],[i,j-hit.before.length+k]);
        assert.equal(message.episode_id,source.episode);
        assert.equal(message.read.arguments.id,source.id);
        assert.equal(message.text,source.text);
        assert.equal(message.text_truncated,false);
      }
      return [i,j,length];
    });
    const refs=[...new Set(evidence.map(e=>e.trim()))].map(e=>turns.get(e));
    // Missing or ambiguous references receive no credit on the full set.
    const gold=refs.length && refs.every(Boolean) ? refs.map(p=>[p.i,p.j]) : null;
    console.log(JSON.stringify({index,q,gold,hits}));
  }
}

// Query each budget independently. Store signed positions in increasing
// budget tiers so the offline scorer can reconstruct each selected set.
async function measureFocus(client,known,index,q,question,conversation) {
  const hits=[];
  for (const focus of [2,4,12]) {
    const page=await searchArchive(client,"brain_dev",{mode:"blend",contextual:true,query:question,limit:5,focus});
    assert.equal(page.hits.length,5);
    for (const [rank,hit] of page.hits.entries()) {
      const {i,j,text}=known.get(hit.id);
      assert.equal(text,hit.text);
      const size=conversation["session_"+i].length;
      const available=Math.min(12,j)+Math.min(12,size-j-1);
      const neighbors=[...hit.before,...hit.after];
      assert.equal(neighbors.length,Math.min(available,focus));
      assert.equal(hit.omitted_neighbors,available-neighbors.length);
      const positions=neighbors.map((v,k)=>{
        const source=known.get(v.id);
        assert.equal(v.read.arguments.id,source.id);
        assert.equal(v.text,source.text);
        assert.equal(v.speaker,source.speaker);
        assert.equal(v.episode_id,hit.episode_id);
        assert.equal(source.i,i);
        assert.equal(v.relative_position,source.j-j);
        assert.ok(k<hit.before.length ? source.j<j : source.j>j);
        return v.relative_position;
      });
      assert.deepEqual(positions,[...new Set(positions)].sort((a,b)=>a-b));
      if (focus===2) hits.push([i,j,positions]);
      else {
        const [session,anchor,previous]=hits[rank];
        assert.deepEqual([session,anchor],[i,j]);
        assert.ok(previous.every(p=>positions.includes(p)));
        previous.push(...positions.filter(p=>!previous.includes(p)));
      }
    }
  }
  console.log(JSON.stringify({index,q,hits}));
}

// Time the database and response assembly on the same plain blend ranking.
// Rotate the four arms. The fourth performs separate context reads.
async function timeWindows(client,known,index,q,question,position) {
  const vector=await embedQueryCached(question.trim());
  const ms=[],bytes=[],ids=[],counts=[];
  const calls=[0,0,0,0];
  const focused=flag==="--time-focus";
  const arms=focused ? [{context:1},{focus:2},{focus:4},{context:12}] : [{},{context:2},{context:12},{}];
  for (let step=0;step<4;step++) {
    const arm=(position/9+step)%4;
    const db={query(...args){ calls[arm]++;return client.query(...args); }};
    const start=performance.now();
    const page=await searchArchive(db,"brain_dev",{
      mode:"blend",query:question,limit:5,...arms[arm],
    },{embedQuery:async()=>vector});
    if (!focused && arm===3) for (const hit of page.hits) {
      const {before,after}=await readEvidence(db,"brain_dev",{id:hit.id,context:2});
      Object.assign(hit,{before,after});
    }
    ms[arm]=performance.now()-start;
    bytes[arm]=Buffer.byteLength(JSON.stringify(page));
    ids[arm]=page.hits.map(h=>h.id);
    counts[arm]=page.hits.map(h=>[...(h.before??[]),...(h.after??[])].map(v=>{
      assert.equal(v.text,known.get(v.id).text);
      return v.id;
    }));
  }
  for (const arm of [1,2,3]) assert.deepEqual(ids[arm],ids[0]);
  if (!focused) assert.deepEqual(counts[1],counts[3]);
  const turns=counts.map(sets=>sets.flat().length+ids[0].length);
  console.log(JSON.stringify({index,q,position,ms,bytes,turns,calls}));
}

async function search(client,known,query,mode) {
  const ids=[];
  let offset=0;
  do {
    const deep=flag==="--deep-blend" && mode==="blend";
    const rerank=deep || (flag==="--combined" && mode==="blend");
    const contextual=rerank || (flag==="--contextual" && mode==="blend");
    const input={mode,wide:mode==="hybrid",query,contextual,rerank,deep};
    const page=await searchArchive(client,"brain_dev",{...input,limit:20,offset});
    if (input.contextual && !offset) {
      const single=await searchArchive(client,"brain_dev",{...input,limit:1});
      assert.deepEqual(single.hits,page.hits.slice(0,1));
      const short=await searchArchive(client,"brain_dev",{...input,limit:5});
      assert.deepEqual(short.hits,page.hits.slice(0,5));
    }
    for (const hit of page.hits) {
      const p=known.get(hit.id);
      assert.equal(hit.episode_id,p.episode);
      assert.equal(hit.text,p.text.slice(0,4000));
      if (ids.length<5) {
        assert.equal(hit.read.arguments.id,hit.id);
        const {evidence}=await readEvidence(client,"brain_dev",{...hit.read.arguments,context:0,text_limit:4000});
        assert.equal(evidence.text,hit.text);
      }
      ids.push(hit.id);
    }
    offset=page.next_offset;
    assert.ok(offset===null || (page.hits.length===20 && offset===ids.length && offset<80));
  } while (offset!==null);
  assert.equal(new Set(ids.map(id=>known.get(id).i)).size,ids.length);
  return ids;
}

const [file,flag,control]=process.argv.slice(2);
assert.ok(process.argv.length===3 || (process.argv.length===4 && ["--contextual","--combined","--deep-blend","--time-depth","--windows","--focus","--time-focus","--time-windows","--time-contextual"].includes(flag)) || (process.argv.length===5 && ["--time-against","--time-contextual","--time-leader"].includes(flag)),
  "Supply the LoCoMo file and optionally --contextual, --combined, --deep-blend, --time-depth, --windows, --focus, --time-focus, --time-windows, --time-contextual [previous checkout], --time-leader <previous checkout> or --time-against <previous checkout>");
const compare=flag==="--time-against" ? await (await import("./compare-reuse.mjs")).pairedSearch(control) : null;
const previous=(flag==="--time-contextual" || flag==="--time-leader") && control
  ? (await import(pathToFileURL(resolve(control,"scripts/lib/tbrain-store.mjs")))).searchArchive : null;
if (previous) assert.notEqual(previous,searchArchive);
const bytes=readFileSync(file);
assert.equal(createHash("sha256").update(bytes).digest("hex"),"79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4");
assert.equal(WEIGHTS_DTYPE,"q8");
const {client,close}=await createTbrainTestDatabase();
let n=0,scorer;
try {
  if (flag==="--time-leader" || flag==="--time-depth") {
    const {loadReranker,scoreBatches}=await import("../../scripts/lib/archive-rerank.mjs");
    const model=await loadReranker();
    scorer={
      score:(query,texts)=>scoreBatches(model,query,texts,true),
      async close(){
        for (const worker of model.workers) worker.close();
        await model.network.dispose();
      },
    };
  }
  await client.query("set search_path=brain_dev,public");
  await client.query("drop index brain_dev.evidence_embedding_idx");
  for (const [index,{conversation,qa}] of JSON.parse(bytes).entries()) {
    await client.query("begin");
    try {
      const known=await seed(client,index,conversation);
      if (flag==="--windows") {
        await windows(client,known,index,conversation,qa);
        n+=qa.length;
        continue;
      }
      for (const [q,{question,evidence,category}] of qa.entries()) {
        if (flag==="--focus") {
          await measureFocus(client,known,index,q,question,conversation);
          n++;
          continue;
        }
        if (flag==="--time-windows" || flag==="--time-focus") {
          if (n%9===0) await timeWindows(client,known,index,q,question,n);
          n++;
          continue;
        }
        const refs=evidence.map(e=>/^D(\d+):\d+$/.exec(e.trim())).filter(Boolean);
        if (!refs.length) continue;
        if (flag==="--time-depth") {
          const position=n++;
          if (position%9) continue;
          const vector=await embedQueryCached(question.trim());
          const ids=[],ms=[];
          const deps={embedQuery:async()=>vector,scorePassages:scorer.score};
          for (const j of position%2?[1,0]:[0,1]) {
            const input={mode:"blend",query:question,contextual:true,rerank:true,deep:!!j,limit:10};
            const start=performance.now();
            const page=await searchArchive(client,"brain_dev",input,deps);
            ms[j]=performance.now()-start;
            ids[j]=page.hits.map(hit=>known.get(hit.id).i);
          }
          assert.deepEqual(ids[0].slice(0,5),ids[1].slice(0,5));
          console.log(JSON.stringify({index,q,ms,ids}));
          continue;
        }
        if (flag==="--time-leader") {
          const position=n++;
          if (position%9) continue;
          const vector=await embedQueryCached(question.trim());
          const ids=[],ms=[],calls=[0,0,0];
          // Rotate first position and bypass score memoization in all three arms.
          for (let step=0;step<3;step++) {
            const j=(position/9+step)%3;
            const reader=j===0?previous:searchArchive;
            const input={mode:"blend",query:question,contextual:true,rerank:j===2,limit:1};
            const deps={embedQuery:async()=>vector,scorePassages:(query,texts)=>{
              calls[j]++;
              return scorer.score(query,texts);
            }};
            const start=performance.now();
            const page=await reader(client,"brain_dev",input,deps);
            ms[j]=performance.now()-start;
            ids[j]=known.get(page.hits[0].id).i;
            assert.equal(page.next_offset,1);
          }
          assert.equal(ids[0],ids[1]);
          console.log(JSON.stringify({index,q,ids,ms,calls}));
          continue;
        }
        if (flag==="--time-contextual") {
          // Sample every ninth eligible question. Compute the embedding
          // before timing either search and alternate their order.
          const position=n++;
          if (position%9) continue;
          const vector=await embedQueryCached(question.trim());
          const ms=[],ids=[];
          for (const j of position%2?[1,0]:[0,1]) {
            const searchPage=j===0 && previous ? previous : searchArchive;
            const start=performance.now();
            const page=await searchPage(client,"brain_dev",{
              mode:"blend",query:question,contextual:!!previous || !!j,limit:10,
            },{embedQuery:async()=>vector});
            ms[j]=performance.now()-start;
            ids[j]=page.hits.map(hit=>known.get(hit.id).i);
          }
          assert.deepEqual(new Set(ids[0]),new Set(ids[1]));
          console.log(JSON.stringify({index,q,ms,ids}));
          continue;
        }
        if (compare) {
          const input={query:question,mode:"blend",limit:20};
          const {ms}=await compare(client,input,await embedQueryCached(question),n%2);
          console.log(JSON.stringify({n,index,q,ms}));
          n++;
          continue;
        }
        const wide=await search(client,known,question,"hybrid");
        const blend=await search(client,known,question,"blend");
        assert.deepEqual(new Set(blend),new Set(wide));
        const gold=[...new Set(refs.map(m=>Number(m[1])))];
        assert.ok(gold.every(i=>conversation["session_"+i]));
        console.log(JSON.stringify({index,q,category,gold,wide:wide.map(id=>known.get(id).i),order:blend.map(id=>wide.indexOf(id))}));
        n++;
      }
    } finally { await client.query("rollback"); }
  }
  assert.equal(n,["--windows","--focus","--time-focus","--time-windows"].includes(flag)?1986:1978);
} finally {
  try { await scorer?.close(); } finally { await close(); }
}
