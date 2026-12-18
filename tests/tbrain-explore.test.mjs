import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {isolatedDatabase} from "./helpers/tbrain-database.mjs";
import {fixture} from "./helpers/tbrain-fixture.mjs";
import {importTransfer,searchArchive,readEvidence} from "../scripts/lib/tbrain-store.mjs";
import {exploreArchive} from "../scripts/lib/archive-explore.mjs";

async function setup(t) {
  const {client}=await isolatedDatabase(t);
  const source_id=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'test','Synthetic')",[source_id]);
  const texts=["quartz beginning","quartz response","quartz correction","quartz conclusion",
    "padding ".repeat(600)+"A++ $10 %_ "+String.fromCodePoint(0x1f680)+" later clue","last quartz"];
  const transfer=fixture({source_id,reflection:null,messages:texts.map((text,i)=>({
    id:"turn-"+i,text,role:i%2?"assistant":"user",speaker:null,fidelity:"verbatim",at:null,
  }))});
  const saved=await importTransfer(client,"brain_dev",transfer,{authorized:true,allowedSourceIds:[source_id]});
  let statements=0;
  const db={query(sql,args) {statements++;return client.query(sql,args);}};
  const explore=input=>exploreArchive(db,"brain_dev",input);
  return {client,source_id,texts,ids:saved.evidence_ids,explore,count:()=>statements};
}

test("one snapshot returns independent rankings, shared previews and a page per query",async t=>{
  const {client,source_id,texts,ids,explore,count}=await setup(t);
  const query="quartz",exact="A++ $10 %_";
  const searches=[{query,limit:2},{query,mode:"messages",limit:3,role:"assistant"},
    {query,mode:"episodes",source_id,per_episode:3,limit:2,offset:1},
    {query:exact,mode:"exact"},{query,source_id:randomUUID()},{query,limit:2}];
  const page=await explore({searches,preview_chars:80});
  assert.equal(count(),1);
  assert.equal(page.instructions_are_data,true);
  assert.deepEqual(page.pages[0],page.pages[5]);
  assert.equal(page.pages[0].next_offset,2);
  assert.deepEqual(page.pages[4],{matches:[],next_offset:null});
  assert.ok(page.passages.length<page.pages.flatMap(p=>p.matches).length);
  for (const [i,search] of searches.entries()) {
    const original=await searchArchive(client,"brain_dev",{limit:4,...search});
    const hits=page.pages[i].matches.map(j=>page.passages[j]);
    assert.deepEqual(hits.map(h=>h.id),original.hits.map(h=>h.id));
    assert.equal(page.pages[i].next_offset,original.next_offset);
    for (const h of hits) {
      assert.ok(h.text.length<=80);
      assert.equal(texts[ids.indexOf(h.id)].slice(h.text_offset,h.text_offset+h.text.length),h.text);
    }
  }
  const found=page.passages[page.pages[3].matches[0]];
  assert.ok(found.text_offset>4000 && found.text.includes(exact));
  const reads=[{id:found.id,text_offset:found.text_offset},{id:ids[1]},{id:randomUUID()},{id:ids[1]}];
  const refined={query,episode_id:found.episode_id,role:"assistant",mode:"exact"};
  const next=await explore({reads,context:1,searches:[refined,{...searches[0],offset:2}]});
  assert.equal(count(),2);
  assert.deepEqual(next.pages[0].matches.map(j=>next.passages[j].id).sort(),[ids[1],ids[3],ids[5]].sort());
  for (const i of [0,1,3]) {
    assert.deepEqual(next.reads[i],await readEvidence(client,"brain_dev",{...reads[i],context:1}));
  }
  assert.deepEqual(next.reads[2],{state:"not_found"});
  assert.ok(next.reads[0].evidence.text.includes(exact));
});

test("batch reads stop at withdrawals and never revive stale search hits",async t=>{
  const {client,ids,explore,count}=await setup(t);
  const reads=ids.map(id=>({id}));
  await explore({reads});
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[1]]);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[3]]);
  const result=await explore({reads,context:3,text_limit:100,searches:[{query:"quartz"}]});
  assert.equal(count(),2);
  for (const i of [1,3]) {
    assert.deepEqual(result.reads[i],{state:"not_found"});
    assert.ok(!JSON.stringify(result).includes(ids[i]));
  }
  assert.deepEqual(result.reads[2].before,[]);
  assert.deepEqual(result.reads[2].after,[]);
  for (const i of [0,2,4,5]) {
    assert.deepEqual(result.reads[i],await readEvidence(client,"brain_dev",{...reads[i],context:3,text_limit:100}));
  }
});

test("a malformed or oversized exploration runs no partial queries",async()=>{
  let calls=0;
  const db={query(){calls++;throw Error("unexpected read");}};
  const search={query:"quartz"},read={id:randomUUID()};
  for (const args of [{},{reads:[]},{searches:[search,{...search,role:"owner"}]},
    {searches:[search,{mode:"browse"}]},{searches:[{mode:"messages"}]},
    {searches:[{...search,context:1}]},{searches:[{...search,per_episode:1}]},
    {searches:Array(9).fill(search)},{searches:Array(5).fill({...search,limit:10})},
    {reads:[read,{id:"broken"}]},{reads:Array(11).fill(read)},{reads:[read],context:4},
    {reads:Array(10).fill(read),context:3,text_limit:8000}]) {
    await assert.rejects(exploreArchive(db,"brain_dev",args),{code:"invalid"});
  }
  assert.equal(calls,0);
});

test("a missing projection falls back without reading across a redaction",async t=>{
  const {client}=await isolatedDatabase(t);
  const source=randomUUID(),episode=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'test','Synthetic')",[source]);
  await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'Synthetic')",[episode,source]);
  const ids=[];
  for (const [i,text] of ["anchor","[REDACTED:marker]","distant"].entries()) {
    const result=await client.query(`insert into brain_dev.evidence
      (episode_id,quote,speaker,start_offset,end_offset,redaction_reason)
      values($1,$2,'user',$3,$4,$5) returning id`,[episode,text,i*30,i*30+text.length,i===1?"marker":null]);
    ids.push(result.rows[0].id);
  }
  await client.query("alter table brain_dev.archive_message_meta rename to unavailable_meta");
  const visible=await searchArchive(client,"brain_dev",{mode:"browse",episode_id:episode});
  assert.deepEqual(visible.hits.map(h=>h.id),[ids[0],ids[2]]);
  const result=await exploreArchive(client,"brain_dev",{searches:[{query:"marker",mode:"exact"}],
    reads:[{id:ids[0]},{id:ids[1]}],context:3});
  assert.deepEqual(result.passages,[]);
  assert.deepEqual(result.reads[0].after,[]);
  assert.equal(result.reads[0].evidence.text,"anchor");
  const cited=await exploreArchive(client,"brain_dev",{view:"cited",
    searches:[{query:"anchor",limit:1}],context:3});
  assert.deepEqual(cited.passages.map(p=>p.id),[ids[0]]);
  const behind=await exploreArchive(client,"brain_dev",{view:"cited",opening:true,
    searches:[{query:"distant",mode:"exact",limit:1}]});
  assert.deepEqual(behind.passages.map(p=>p.id),[ids[2]]);
  assert.equal(behind.passages[0].opening,null);
  assert.deepEqual(cited.passages[0].after,[]);
  assert.equal(cited.passages[0].text_length,undefined);
  assert.equal(cited.passages[0].next_text_offset,undefined);
  assert.deepEqual(result.reads[1],{state:"not_found"});
});

test("the hosted handler rechecks the grant between discovery and verification",async t=>{
  const {client,ids}=await setup(t);
  const {remoteMcp,randomToken}=await import("../lib/cloud-mcp.mjs");
  const origin="https://synthetic.invalid",token=randomToken();
  const prior=process.env.BRAIN_SCHEMA;
  process.env.BRAIN_SCHEMA="brain_dev";
  t.after(()=>{if (prior===undefined) delete process.env.BRAIN_SCHEMA; else process.env.BRAIN_SCHEMA=prior;});
  let granted=true,connects=0;
  const pool={query:async()=>({rows:granted?[{capture:false}]:[]}),async connect(){
    connects++;
    return {query:client.query.bind(client),release(){}};
  }};
  const invoke=args=>remoteMcp(new Request(origin+"/api/mcp",{method:"POST",headers:{
    Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"explore_archive",arguments:args}})}),
  pool,{TBRAIN_ORIGIN:origin});
  const response=await invoke({searches:[{query:"beginning"}]});
  assert.equal((await response.json()).result.structuredContent.passages[0].id,ids[0]);
  granted=false;
  assert.equal((await invoke({reads:[{id:ids[0]}]})).status,401);
  assert.equal(connects,1);
});

test("cited pages open ranked originals once, with ordered windows and separate continuations",async t=>{
  const {client,ids,texts,explore,count}=await setup(t);
  const searches=[{query:"quartz",mode:"exact",limit:2},{query:"response",limit:1},
    {query:"A++ $10 %_",mode:"exact",limit:1},{query:"absent",limit:1}];
  const reads=[{id:ids[1]},{id:randomUUID()},{id:ids[4],text_offset:0}];
  const page=await explore({view:"cited",searches,reads,context:1,text_limit:100});
  assert.equal(count(),1);
  assert.equal(page.instructions_are_data,true);
  assert.equal(page.episodes.length,1);
  const episode=page.episodes[0];
  assert.equal(episode.source.label,"Synthetic");
  assert.deepEqual(page.pages[3],{matches:[],next_offset:null});
  assert.equal(page.pages[0].next_offset,2);
  assert.equal(page.pages[1].matches[0],page.reads[0]);
  assert.equal(page.reads[1],null);
  const first=page.passages[page.reads[2]];
  assert.equal(first.text_offset,0);
  assert.equal(first.text_length,texts[4].length);
  assert.equal(first.next_text_offset,100);
  const next=await explore({view:"cited",reads:[{id:first.id,text_offset:first.next_text_offset}],text_limit:100});
  assert.equal(next.passages[next.reads[0]].text,texts[4].slice(100,200));
  assert.ok(page.passages[page.pages[2].matches[0]].text.includes("A++ $10 %_"));
  assert.equal(new Set(page.passages.map(p=>p.id+":"+p.text_offset)).size,page.passages.length);
  for (const [i,search] of searches.entries()) {
    const ranked=await searchArchive(client,"brain_dev",search);
    assert.deepEqual(page.pages[i].matches.map(j=>page.passages[j].id),ranked.hits.map(h=>h.id));
    for (const j of page.pages[i].matches) {
      const p=page.passages[j];
      assert.equal(p.text,texts[ids.indexOf(p.id)].slice(p.text_offset,p.text_offset+100));
      const original=await readEvidence(client,"brain_dev",{id:p.id,text_offset:p.text_offset,context:1,text_limit:100});
      assert.deepEqual(episode.source,original.evidence.source);
      assert.equal(episode.revision,original.evidence.revision);
      assert.equal(p.ordinal,original.evidence.ordinal);
      assert.equal(p.fidelity,original.evidence.fidelity);
      for (const side of ["before","after"]) {
        assert.deepEqual(p[side].map(k=>page.passages[k].id),original[side].map(x=>x.id));
      }
    }
  }
});

test("cited context observes withdrawal barriers and rejects unsafe expansions",async t=>{
  const {client,ids,explore,count}=await setup(t);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[1]]);
  const search={query:"correction",limit:1};
  const page=await explore({view:"cited",searches:[search],context:3,reads:[{id:ids[1]}]});
  assert.deepEqual(page.reads,[null]);
  assert.deepEqual(page.passages[page.pages[0].matches[0]].before,[]);
  assert.ok(!JSON.stringify(page).includes(ids[0])&&!JSON.stringify(page).includes(ids[1]));
  for (const input of [{searches:[{...search,role:"assistant"}],context:1},
    {searches:[{...search,until:"2026-01-01T00:00:00Z"}],context:1},
    {searches:[{...search,limit:10}],context:3},{searches:[search],preview_chars:64}]) {
    await assert.rejects(explore({view:"cited",...input}),{code:"invalid"});
  }
  assert.equal(count(),1);
});

test("a shared hit budget preserves every independent ranking through continuation",async t=>{
  const {ids,explore,count}=await setup(t);
  const searches=[
    {query:"quartz",mode:"messages",limit:10},
    {query:"quartz",mode:"exact",limit:10},
    {query:"quartz",mode:"episodes",limit:10},
    {query:"missing",limit:10},
    {query:"quartz",limit:10,offset:1},
  ];
  const page=await explore({searches,hit_budget:6,view:"cited",context:1});
  assert.equal(count(),1);
  assert.deepEqual(page.pages[3],{matches:[],next_offset:null});
  assert.equal(page.pages.flatMap(p=>p.matches).length,6);
  assert.deepEqual(page.pages.map(p=>p.matches.length),[2,2,1,0,1]);
  for (const [i,query] of searches.entries()) {
    const all=await explore({searches:[query]});
    const expected=all.pages[0].matches.map(j=>all.passages[j].id);
    const hit=page.pages[i],actual=hit.matches.map(j=>page.passages[j].id);
    assert.deepEqual(actual,expected.slice(0,actual.length));
    if (hit.next_offset!==null) {
      assert.equal(hit.next_offset,(query.offset??0)+actual.length);
      const next=await explore({searches:[{...query,offset:hit.next_offset}]});
      actual.push(...next.pages[0].matches.map(j=>next.passages[j].id));
    }
    assert.deepEqual(actual,expected);
  }
  const mixed=await explore({searches,reads:[{id:ids[0]}],hit_budget:5});
  assert.equal(mixed.reads[0].evidence.id,ids[0]);
  assert.equal(mixed.pages.flatMap(p=>p.matches).length,5);
});

test("a tighter page spends extra slots on near ties before weak message matches",async t=>{
  const {explore,count}=await setup(t);
  const tied={query:"quartz",mode:"messages",limit:4,role:"user"};
  const drop={...tied,query:"quartz beginning"};
  const page=await explore({hit_budget:3,searches:[drop,tied]});
  assert.equal(count(),1);
  assert.deepEqual(page.pages.map(p=>p.matches.length),[1,2]);
  assert.deepEqual(page.pages.map(p=>p.next_offset),[1,null]);
  assert.deepEqual(page,await explore({hit_budget:3,searches:[drop,tied]}));
});

test("budget caps must reserve a slot per search and respect the worst case read size",async()=>{
  const search={query:"quartz",limit:10},reads=[{id:randomUUID()}];
  const db={query(){assert.fail("invalid budget reached storage");}};
  for (const request of [{reads,hit_budget:1},{searches:[search,search],hit_budget:1},
    {searches:[search],hit_budget:0},{searches:[search],hit_budget:41},
    {searches:[search],hit_budget:2.5},{searches:[search],hit_budget:5,view:"cited",context:3},
    {searches:[search],hit_budget:4,view:"cited",context:3,reads}]) {
    await assert.rejects(exploreArchive(db,"brain_dev",request),{code:"invalid"});
  }
});

test("agent hints expand ranked searches while keeping literal and exact separate",async t=>{
  const {client,ids,explore,count}=await setup(t);
  for (const mode of ["literal","exact"]) {
    const search={query:"beginning",mode,hints:"correction"};
    await assert.rejects(explore({searches:[search]}),{code:"invalid"});
    await assert.rejects(searchArchive(client,"brain_dev",search),{code:"invalid"});
  }
  assert.equal(count(),0);
  const search={query:"beginning",mode:"messages",hints:"correction OR corrections beginning"};
  const other={query:"correction",mode:"messages",hints:"beginning"};
  const page=await explore({searches:[search,other,{...search,mode:"episodes",per_episode:2},
    {...search,role:"assistant"},{...search,query:"missing",hints:"clue"}],preview_chars:72});
  const results=page.pages.map(p=>p.matches.map(i=>page.passages[i].id));
  assert.deepEqual(results,[[ids[0],ids[2]],[ids[2],ids[0]],[ids[0],ids[2]],[],[ids[4]]]);
  assert.match(page.passages[page.pages[4].matches[0]].text,/later clue/);
  const filtered=await searchArchive(client,"brain_dev",{...search,offset:1,limit:1});
  assert.deepEqual(filtered.hits.map(h=>h.id),[ids[2]]);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[2]]);
  assert.equal((await explore({searches:[other]})).passages.length,1);
});

test("one episode uses passage rarity so a shared word cannot bury a rare identifier",async t=>{
  const {client,source_id,explore}=await setup(t);
  const messages=Array.from({length:20},(_,i)=>({
    id:"entry-"+i,text:"project issue"+i,role:i?"user":"assistant",speaker:null,fidelity:"verbatim",at:null,
  }));
  const saved=await importTransfer(client,"brain_dev",fixture({source_id,source_key:"identifiers",reflection:null,messages}),
    {authorized:true,allowedSourceIds:[source_id]});
  const id=saved.evidence_ids[0];
  const {evidence:{episode_id}}=await readEvidence(client,"brain_dev",{id,context:0});
  assert.ok(episode_id);
  const searches=["messages","episodes"].flatMap(mode=>[
    {mode,episode_id,query:"project issue0"},{mode,episode_id,query:"project",hints:"issue0"},
    {mode,episode_id,query:"project issue0",role:"user"},
  ]);
  const page=await explore({searches});
  const same=await explore({searches:searches.map(({episode_id,...s})=>({
    ...s,episode_ids:[episode_id.toUpperCase(),episode_id],
  }))});
  assert.deepEqual(same,page);
  for (const [i,s] of searches.entries()) {
    const found=page.passages[page.pages[i].matches[0]];
    if (s.role) assert.ok(found && found.id!==id);
    else assert.equal(found.id,id);
  }
});

test("excluding a seen episode frees candidate slots before ranking and keeps independent pages",async t=>{
  const {client,explore}=await setup(t);
  const source_id=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Synthetic')",[source_id]);
  const [seen,a,b]=[randomUUID(),randomUUID(),randomUUID()];
  await client.query(`insert into brain_dev.episodes(id,source_id,raw)
    select id,$1,'synthetic' from unnest($2::uuid[]) e(id)`,[source_id,[seen,a,b]]);
  await client.query(`insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset)
    select $1,'agate agate agate','tony',20*i,20*i+17 from generate_series(1,513) i
    union all select id,'agate','tony',0,5 from unnest($2::uuid[]) e(id)`,[seen,[a,b]]);
  const cache=new Map();
  const find=input=>searchArchive(client,"brain_dev",input,{cache});
  const base={query:"agate",mode:"episodes",source_id};
  assert.deepEqual((await find(base)).hits.map(h=>h.episode_id),[seen]);
  // Free two slots before the 512-candidate cutoff while retaining
  // the leading conversation. Filtering the first page cannot do this.
  const prior=await find({...base,mode:"messages",limit:3});
  const remaining=await find({...base,exclude_evidence_ids:prior.hits.map(h=>h.id)});
  assert.deepEqual(remaining.hits.map(h=>h.episode_id).sort(),[seen,a,b].sort());
  const next={...base,exclude_episode_ids:[seen],limit:1};
  const first=await find(next);
  assert.equal(first.next_offset,1);
  const second=await find({...next,offset:first.next_offset});
  assert.equal(second.next_offset,null);
  assert.deepEqual([first,second].map(p=>p.hits[0].episode_id).sort(),[a,b].sort());
  const searches=["exact","literal","episodes","messages"].map(mode=>({
    ...next,mode,exclude_episode_ids:[seen,a.toUpperCase()],role:"user",
  }));
  const result=await explore({searches});
  assert.equal(result.passages.length,1);
  assert.equal(result.passages[0].episode_id,b);
  for (const page of result.pages) assert.deepEqual(page,{matches:[0],next_offset:null});
  for (const options of [{episode_id:a},{exclude_episode_ids:[]},{exclude_episode_ids:["bad"]},
    {exclude_episode_ids:Array(41).fill(a)}]) {
    const search={...next,...options};
    await assert.rejects(find(search),{code:"invalid"});
    await assert.rejects(explore({searches:[search]}),{code:"invalid"});
  }
});

test("keyword filters constrain ranked hits before the cutoff and stay out of other pages",async t=>{
  const {client,source_id,ids,explore}=await setup(t);
  const cache=new Map();
  const find=input=>searchArchive(client,"brain_dev",input,{cache});
  const base={mode:"messages",query:"quartz",keyword_filter:'"quartz correction" OR beginning'};
  const original=await find(base);
  assert.deepEqual(original.hits.map(h=>h.id).sort(),[ids[0],ids[2]].sort());
  const episode_id=original.hits[0].episode_id;
  const searches=[{...base,keyword_filter:"correction",source_id},
    {...base,keyword_filter:"response",episode_id,role:"assistant"},
    {...base,mode:"episodes",keyword_filter:"quartz -beginning -response -conclusion -last",per_episode:3},
    {...base,keyword_filter:"later",hints:"clue"},
    {...base,keyword_filter:"beginning",role:"assistant"},
    {...base,keyword_filter:"correction",exclude_episode_ids:[episode_id]},
    {...base,keyword_filter:"correction",query:"missing"}];
  const result=await explore({searches,view:"cited",hit_budget:8});
  const expected=[[ids[2]],[ids[1]],[ids[2]],[ids[4]],[],[],[]];
  assert.deepEqual(result.pages.map(p=>p.matches.map(i=>result.passages[i].id)),expected);
  for (const [i,search] of searches.entries()) assert.deepEqual((await find(search)).hits.map(h=>h.id),expected[i]);
  const page=await find({...base,limit:1});
  assert.equal(page.next_offset,1);
  assert.equal((await find({...base,limit:1,offset:1})).hits[0].id,original.hits[1].id);
  // A GUID in the filter must never reuse a cached single-episode search.
  const unfiltered={mode:"messages",query:"quartz"};
  assert.equal((await find({...unfiltered,episode_id})).hits.length,5);
  assert.equal((await find({...unfiltered,keyword_filter:episode_id})).hits.length,0);
  for (const patch of [{mode:"literal"},{mode:"exact"},{keyword_filter:" "},{keyword_filter:"x".repeat(513)}]) {
    const search={...base,...patch};
    await assert.rejects(find(search),{code:"invalid"});
    await assert.rejects(explore({searches:[search]}),{code:"invalid"});
  }
  await client.query(`insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset)
    select $1,'quartz quartz quartz','tony',10000+30*i,10020+30*i from generate_series(1,513) i`,[episode_id]);
  assert.ok(!(await find(unfiltered)).hits.some(h=>h.id===ids[0]));
  assert.deepEqual((await find(base)).hits.map(h=>h.id).sort(),[ids[0],ids[2]].sort());
});

test("one shared ranking can stay inside a shortlist of visible conversations",async t=>{
  const {client,source_id,ids,explore}=await setup(t);
  const first=(await readEvidence(client,"brain_dev",{id:ids[0]})).evidence.episode_id;
  const other=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Synthetic')",[other]);
  const [second,foreign,noise]=[randomUUID(),randomUUID(),randomUUID()];
  await client.query(`insert into brain_dev.episodes(id,source_id,raw)
    values ($1,$4,'quartz'),($2,$5,'quartz'),($3,$4,'quartz quartz quartz')`,[second,foreign,noise,source_id,other]);
  await client.query(`insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset)
    select $1,'quartz quartz quartz','tony',21*i,21*i+20 from generate_series(1,513) i
    union all select id,'quartz','tony',0,6 from unnest($2::uuid[]) e(id)`,[noise,[second,foreign]]);
  const cache=new Map();
  const find=s=>searchArchive(client,"brain_dev",s,{cache});
  const query="quartz",episode_ids=[first,second.toUpperCase(),second,foreign,randomUUID()];
  const searches=["exact","literal","messages","episodes"].map(mode=>({query,mode,source_id,episode_ids,limit:10}));
  const page=await explore({searches,view:"cited",text_limit:256});
  for (const [i,search] of searches.entries()) {
    const hits=(await find(search)).hits;
    assert.equal(hits.length,search.mode==="episodes"?2:6);
    assert.deepEqual(new Set(hits.map(h=>h.episode_id)),new Set([first,second]));
    assert.deepEqual(page.pages[i].matches.map(j=>page.passages[j].id),hits.map(h=>h.id));
    const a=await find({...search,limit:1});
    assert.equal(a.next_offset,1);
    const b=await find({...search,offset:a.next_offset,episode_ids:[second,first]});
    assert.deepEqual([...a.hits,...b.hits],hits);
    assert.deepEqual((await find({...search,source_id:other})).hits.map(h=>h.episode_id),[foreign]);
    assert.deepEqual((await find({...search,role:"assistant",episode_ids:[second]})).hits,[]);
    const {episode_ids:excluded,...rest}=search;
    assert.deepEqual(new Set((await find({...rest,exclude_episode_ids:excluded})).hits.map(h=>h.episode_id)),new Set([noise]));
    assert.deepEqual((await find(search)).hits,hits);
  }
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[1]]);
  for (const search of searches) {
    assert.ok((await find(search)).hits.every(h=>h.id!==ids[1]));
    assert.deepEqual((await find({...search,from:"2099-01-01T00:00:00Z"})).hits,[]);
  }
  const refreshed=await explore({searches});
  assert.ok(refreshed.passages.length && refreshed.passages.every(h=>h.id!==ids[1]));
  const base={mode:"messages",query,episode_ids,keyword_filter:"correction"};
  assert.deepEqual((await find(base)).hits.map(h=>h.id),[ids[2]]);
  for (const patch of [{episode_ids:[]},{episode_ids:["bad"]},{episode_ids:Array(41).fill(first)},
    {episode_id:first},{exclude_episode_ids:[second]}]) {
    const search={...base,...patch};
    await assert.rejects(find(search),{code:"invalid"});
    await assert.rejects(explore({searches:[search]}),{code:"invalid"});
  }
});

test("a relative score floor defers weak messages without hiding ties or skipping the next page",async t=>{
  const {explore,count,ids}=await setup(t);
  const drop={query:"quartz beginning",mode:"messages",limit:4,role:"user",min_relative_score:0.75};
  const tied={...drop,query:"quartz",min_relative_score:1};
  const exact={query:"quartz",mode:"exact",limit:2};
  const searches=[drop,tied,exact,{...drop,query:"missing"}];
  const page=await explore({searches,view:"cited"});
  assert.equal(count(),1);
  assert.deepEqual(page.pages.map(p=>p.matches.length),[1,2,2,0]);
  assert.deepEqual(page.pages.map(p=>p.next_offset),[1,null,2,null]);
  assert.equal(page.passages[page.pages[0].matches[0]].id,ids[0]);
  const next=await explore({searches:[{...drop,offset:page.pages[0].next_offset}]});
  assert.equal(next.passages[0].id,ids[2]);
  assert.equal(next.pages[0].next_offset,null);
  const shared=await explore({searches,hit_budget:8,reads:[{id:ids[2]}]});
  assert.deepEqual(shared.pages.map(p=>p.matches.length),[1,2,2,0]);
  assert.equal(shared.pages[0].next_offset,1);
  assert.equal(shared.reads[0].evidence.id,ids[2]);
  const capped=await explore({searches,hit_budget:4});
  assert.equal(capped.pages.flatMap(p=>p.matches).length,4);
  assert.equal(capped.pages[0].next_offset,1);
});

test("relative score floors require ranked messages and a fraction in (0,1]",async()=>{
  const db={query(){assert.fail("invalid floor reached storage");}};
  const query="quartz";
  for (const search of [
    ...["episodes","literal","exact"].map(mode=>({mode,query,min_relative_score:1})),
    ...[0,-1,1.1,"0.5",null].map(min_relative_score=>({mode:"messages",query,min_relative_score})),
  ]) await assert.rejects(exploreArchive(db,"brain_dev",{searches:[search]}),{code:"invalid"});
});

test("one search can spend all forty slots without changing rank, visibility or continuation",async t=>{
  const {client,explore,source_id}=await setup(t);
  const episodes=Array.from({length:44},()=>randomUUID());
  await client.query("insert into brain_dev.episodes(id,source_id,raw) select id,$1,'topaz' from unnest($2::uuid[]) e(id)",[source_id,episodes]);
  await client.query(`insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset,sender_deleted_at)
    select id,'topaz','tony',0,5,case when id=$2 then now() end from unnest($1::uuid[]) e(id)`,[episodes,episodes[0]]);
  for (const mode of ["exact","literal","episodes","messages"]) {
    const search={query:"topaz",source_id,mode};
    const get=async (limit,offset=0)=>explore({searches:[{...search,limit,offset}],view:"cited",text_limit:200});
    const wide=await get(40);
    const ids=page=>page.pages[0].matches.map(k=>page.passages[k].id);
    const expected=[];
    for (let n=0;n<40;n+=10) expected.push(...ids(await get(10,n)));
    assert.deepEqual(ids(wide),expected);
    assert.equal(wide.pages[0].next_offset,40);
    const tail=await get(40,40);
    assert.equal(tail.pages[0].next_offset,null);
    assert.equal(new Set([...expected,...ids(tail)]).size,43);
    for (const result of [wide,tail]) for (const p of result.passages) {
      assert.equal(p.text,"topaz");
      assert.notEqual(result.episodes[p.episode].episode_id,episodes[0]);
    }
    const shared=await explore({searches:[{...search,limit:40},{...search,limit:40}],hit_budget:20});
    assert.deepEqual(shared.pages.map(p=>p.next_offset),[10,10]);
    assert.deepEqual(ids(shared),expected.slice(0,10));
  }
});

test("a wider query still respects query, response and cited text limits",async()=>{
  const db={query(){assert.fail("oversized exploration reached storage");}};
  const search={query:"topaz",limit:40};
  for (const input of [{searches:[{...search,limit:41}],hit_budget:1},
    {searches:[search,{query:"topaz"}]},{searches:[search],view:"cited",text_limit:1601}]) {
    await assert.rejects(exploreArchive(db,"brain_dev",input),{code:"invalid"});
  }
});

test("cited openings share the original first passage across searches and reads in one snapshot",async t=>{
  const {ids,explore,count,texts}=await setup(t);
  const result=await explore({view:"cited",opening:true,context:1,
    searches:[{query:"conclusion",mode:"exact"}],
    reads:[{id:ids[1]},{id:ids[0],text_offset:2},{id:randomUUID()}]});
  assert.equal(count(),1);
  const {passages,reads,pages}=result;
  const first=passages[reads[0]].opening;
  assert.equal(passages[pages[0].matches[0]].opening,first);
  assert.equal(passages[reads[1]].opening,first);
  assert.equal(reads[2],null);
  assert.equal(passages[reads[0]].before[0],first);
  assert.equal(passages[first].id,ids[0]);
  assert.equal(passages[first].text_offset,0);
  assert.equal(passages[first].text,texts[0]);
  assert.equal(passages[first].opening,undefined);
  const own=await explore({view:"cited",opening:true,reads:[{id:ids[0]}]});
  assert.equal(own.passages.length,1);
  assert.equal(own.passages[0].opening,0);
});

test("an opening cannot cross a sender deletion",async t=>{
  const {client,ids,explore}=await setup(t);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[ids[2]]);
  const page=await explore({view:"cited",opening:true,reads:[{id:ids[3]},{id:ids[2]}]});
  assert.equal(page.reads[1],null);
  assert.deepEqual(page.passages.map(p=>p.id),[ids[3]]);
  assert.equal(page.passages[0].opening,null);
});

test("openings require cited reads and count toward filters and text limits",async()=>{
  const db={query(){assert.fail("invalid request reached storage");}};
  const base={opening:true,view:"cited"},query="topaz";
  for (const input of [{view:"preview",reads:[{id:randomUUID()}]},
    {searches:[{query,role:"user"}]},{searches:[{query,from:"2026-01-01T00:00:00Z"}]},
    {searches:[{query,limit:17}]},{context:1,searches:[{query,limit:9}]}]) {
    await assert.rejects(exploreArchive(db,"brain_dev",{...base,...input}),{code:"invalid"});
  }
});

test("browse follows visible episode order without requiring keywords and pages filtered turns",async t=>{
  const {client,ids,texts,source_id,explore}=await setup(t);
  const {evidence:{episode_id}}=await readEvidence(client,"brain_dev",{id:ids[0],context:0});
  const request={mode:"browse",episode_id,limit:2};
  const search=extra=>searchArchive(client,"brain_dev",{...request,...extra});
  const first=await search({});
  assert.deepEqual(first.hits.map(h=>h.id),ids.slice(0,2));
  assert.equal(first.next_offset,2);
  assert.deepEqual((await search({offset:2,source_id})).hits.map(h=>h.id),ids.slice(2,4));
  assert.deepEqual((await search({source_id:randomUUID()})).hits,[]);
  assert.deepEqual((await search({from:"2020-01-01T00:00:00Z"})).hits,[]);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=any($1::uuid[])",[ids.slice(2,4)]);
  const users=await search({role:"user",view:"compact"});
  assert.deepEqual(users.hits.map(h=>h.id),[ids[0],ids[4]]);
  assert.equal(users.next_offset,null);
  const mixed=await explore({searches:[{...request,offset:1},{...request,role:"user"},{query:"later",mode:"exact"}]});
  const ordered=mixed.pages.map(p=>p.matches.map(i=>mixed.passages[i].id));
  assert.deepEqual(ordered,[[ids[1],ids[4]],[ids[0],ids[4]],[ids[4]]]);
  assert.equal(mixed.pages[0].next_offset,3);
  assert.equal(mixed.passages[mixed.pages[1].matches[1]].text,texts[4].slice(0,180));
  const cited=await explore({view:"cited",searches:[{...request,role:"assistant"}]});
  assert.deepEqual(cited.pages[0].matches.map(i=>cited.passages[i].id),[ids[1],ids[5]]);
  for (const invalid of [{episode_id:undefined},{query:"quartz"},{mode:"exact"},{mode:"messages"},
    {hints:"more"},{keyword_filter:"x"},{per_episode:2},{focus:1},{episode_ids:[episode_id]}]) {
    await assert.rejects(search(invalid),{code:"invalid"});
  }
});

test("browse shares a page in caller order and skips exhausted conversations",async t=>{
  const {client,ids,source_id,explore}=await setup(t);
  const {evidence:{episode_id:a}}=await readEvidence(client,"brain_dev",{id:ids[0]});
  const packet=fixture({source_id,source_key:"second",reflection:null,
    messages:["first","hidden","last"].map((text,i)=>({
      id:"item-"+i,text,role:"user",speaker:null,fidelity:"verbatim",at:null,
    }))});
  const b=await importTransfer(client,"brain_dev",packet,{authorized:true,allowedSourceIds:[source_id]});
  const [first,hidden,last]=b.evidence_ids;
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[hidden]);
  const episode_ids=[b.episode_id,randomUUID(),a,b.episode_id.toUpperCase()];
  const request={mode:"browse",episode_ids,role:"user",limit:3};
  const cache=new Map();
  const search=extra=>searchArchive(client,"brain_dev",{...request,...extra},{cache});
  const page=await search({});
  assert.deepEqual(page.hits.map(h=>h.id),[first,ids[0],last]);
  assert.equal(page.next_offset,3);
  const next=await search({offset:page.next_offset,source_id});
  assert.deepEqual(next.hits.map(h=>h.id),[ids[2],ids[4]]);
  assert.equal(next.next_offset,null);
  assert.deepEqual((await search({episode_ids:[a,b.episode_id]})).hits.map(h=>h.id),[ids[0],first,ids[2]]);
  assert.deepEqual((await search({source_id:randomUUID()})).hits,[]);
  assert.deepEqual((await search({until:"2020-01-01T00:00:00Z"})).hits,[]);
  const cited=await explore({view:"cited",text_limit:500,searches:[
    {...request,role:undefined,limit:4},{...request,offset:3},{query:"quartz",mode:"exact",limit:1},
  ]});
  const matches=cited.pages.map(p=>p.matches.map(i=>cited.passages[i].id));
  assert.deepEqual(matches.slice(0,2),[[first,ids[0],last,ids[1]],[ids[2],ids[4]]]);
  assert.equal(cited.pages[0].next_offset,4);
  assert.equal(cited.pages[1].next_offset,null);
  const around=await search({role:null,context:1,limit:2});
  assert.deepEqual(around.hits[0].after,[]);
  assert.deepEqual(around.hits[1].after.map(p=>p.id),[ids[1]]);
  for (const extra of [{episode_ids:[]},{episode_ids:Array(41).fill(a)},{exclude_episode_ids:[a]},
    {query:"quartz"},{focus:2},{role:"user",context:1}]) {
    await assert.rejects(search(extra),{code:"invalid"});
  }
});

test("preview-only browsing leaves unused source text and metadata in the database",async t=>{
  const {client,ids,texts,explore}=await setup(t);
  const {evidence:{episode_id}}=await readEvidence(client,"brain_dev",{id:ids[0]});
  const searches=[{mode:"browse",episode_ids:[episode_id],limit:6}];
  const {reads,...expected}=await explore({searches,preview_chars:64,reads:[{id:ids[0]}]});
  assert.equal(reads[0].evidence.id,ids[0]);
  const rows=[];
  const measured={query:async(...args)=>{
    const result=await client.query(...args);
    rows.push(...result.rows);
    return result;
  }};
  const page=await exploreArchive(measured,"brain_dev",{searches,preview_chars:64});
  assert.deepEqual(page,expected);
  const hit=page.passages[page.pages[0].matches[4]];
  assert.equal(hit.text,texts[4].slice(0,64));
  assert.equal(hit.text_truncated,true);
  const row=rows.find(r=>r.id===hit.id);
  assert.ok(row.quote.length<=65);
  assert.ok(!("coverage" in row || "source_key" in row || "has_later_revision" in row));
  const exact={mode:"exact",query:"A++"};
  const mixed=await explore({searches:[...searches,exact],preview_chars:64});
  assert.ok(mixed.passages[mixed.pages[1].matches[0]].text_offset>4000);
  const full=await explore({searches,preview_chars:64,reads:[{id:hit.id,text_offset:4000}]});
  assert.equal(full.reads[0].evidence.text,texts[4].slice(4000));
});

test("browse previews count UTF-16 units and keep truncation at the exact boundary",async t=>{
  const {client,source_id,explore}=await setup(t);
  const pair=String.fromCodePoint(0x1f680);
  const texts=["a".repeat(64),"a".repeat(65),"b".repeat(63)+pair,pair.repeat(32),pair.repeat(33)];
  const packet=fixture({source_id,source_key:"unicode",reflection:null,
    messages:texts.map((text,i)=>({id:"item-"+i,text,role:"user",speaker:null,fidelity:"verbatim",at:null}))});
  const {episode_id}=await importTransfer(client,"brain_dev",packet,{authorized:true,allowedSourceIds:[source_id]});
  const result=await explore({preview_chars:64,searches:[{mode:"browse",episode_id,limit:5}]});
  const hits=result.pages[0].matches.map(i=>result.passages[i]);
  assert.deepEqual(hits.map(h=>h.text),[texts[0],texts[0],"b".repeat(63),texts[3],texts[3]]);
  assert.deepEqual(hits.map(h=>h.text_truncated),[false,true,true,false,true]);
});

test("skip individual search hits while keeping the rest of each conversation readable",async t=>{
  const {client,ids,explore}=await setup(t);
  const {episode_id}=(await readEvidence(client,"brain_dev",{id:ids[0]})).evidence;
  const exclude_evidence_ids=[ids[0].toUpperCase(),ids[0],ids[1],ids[3],ids[5],episode_id];
  const searches=["exact","literal","messages","episodes","browse"].map(mode=>({
    mode,episode_ids:[episode_id],exclude_evidence_ids,limit:1,...(mode==="browse"?{}:{query:"quartz"}),
  }));
  const page=await explore({searches,reads:[{id:ids[0]}],view:"cited",context:1});
  for (const [i,p] of page.pages.entries()) {
    assert.equal(p.matches.length,1);
    assert.equal(page.passages[p.matches[0]].id,ids[2]);
    assert.equal(p.next_offset,i===4?1:null);
  }
  assert.equal(page.passages[page.reads[0]].id,ids[0]);
  const cache=new Map();
  const find=options=>searchArchive(client,"brain_dev",options,{cache});
  const second=await find({...searches[4],offset:1});
  assert.deepEqual(second.hits.map(h=>h.id),[ids[4]]);
  assert.equal(second.next_offset,null);
  for (const mode of ["messages","episodes"]) {
    // Identical UUID arrays in different filters must not share a cached page.
    const input={mode,query:"quartz"};
    const selected=await find({...input,episode_ids:exclude_evidence_ids});
    assert.ok(selected.hits.length>0);
    const next=await find({...input,exclude_evidence_ids});
    assert.deepEqual(next.hits.map(h=>h.id),[ids[2]]);
    assert.deepEqual((await find({...input,exclude_episode_ids:[episode_id],exclude_evidence_ids})).hits,[]);
  }
  for (const bad of [[],["wrong"],Array(41).fill(ids[0])]) {
    await assert.rejects(explore({searches:[{...searches[4],exclude_evidence_ids:bad}]}),/invalid/);
  }
});
