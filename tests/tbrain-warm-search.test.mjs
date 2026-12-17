import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { makeClient } from "../scripts/brain.mjs";
import { createTbrainTestDatabase } from "./helpers/tbrain-database.mjs";
import { searchArchive } from "../scripts/lib/tbrain-store.mjs";

test("warm archive pages reuse only ranked IDs and reject stale rankings", async t => {
  const { client, url, close } = await createTbrainTestDatabase();
  const writer = makeClient({ connectionString: url });
  await writer.connect();
  t.after(async () => { await writer.end(); await close(); });
  const source = randomUUID(), episode = randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Synthetic')", [source]);
  await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'Synthetic')", [episode,source]);
  const insert = (db, n, quote) => db.query(`insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset)
    values($1,$2,'tony',$3::int,$3::int+length($2))`, [episode,quote,n]);
  await insert(client, 0, "quartz");
  await insert(client, 100, "quartz quartz");
  const cache = new Map();
  let ranks = 0, calls = 0;
  const observed = { query(sql, args) {
    calls++;
    if (sql.includes("ts_rank_cd")) ranks++;
    return client.query(sql, args);
  } };
  const read = async (changes = {}) => {
    const input = { query: "quartz", role: "user", limit: 1, ...changes };
    const result = await searchArchive(observed, "brain_dev", input, { cache });
    assert.deepEqual(result, await searchArchive(client, "brain_dev", input));
    return result;
  };
  await client.query("begin isolation level repeatable read read only");
  const first = await read();
  assert.equal(first.next_offset,1);
  assert.deepEqual(await read(), first);
  assert.equal(calls,2);
  assert.equal(ranks,1);
  assert.ok(!JSON.stringify([...cache]).includes("quartz"));
  for (const extra of [{offset:1},{role:"assistant"},{source_id:randomUUID()},{limit:2},
    {from:"2020-01-01T00:00:00Z"},{until:"2021-01-01T00:00:00Z"}]) await read(extra);
  assert.equal(ranks,7);
  await client.query("commit");
  await writer.query("begin");
  await insert(writer, 200, "quartz quartz quartz");
  assert.deepEqual(await read(), first);
  await writer.query("commit");
  await client.query("begin isolation level repeatable read read only");
  const updated = await read();
  assert.equal(updated.hits[0].text,"quartz quartz quartz");
  const before = ranks;
  assert.deepEqual(await read(),updated);
  assert.equal(ranks,before);
  await client.query("commit");
  await client.query("begin");
  await insert(client, 300, "quartz quartz quartz quartz");
  assert.equal((await read()).hits[0].text,"quartz quartz quartz quartz");
  await client.query("rollback");
  assert.deepEqual(await read(), updated);
  await writer.query("update brain_dev.sources set label='Changed' where id=$1", [source]);
  assert.equal((await read()).hits[0].source.label,"Changed");
});

test("a new hosted request still authenticates and re-reads its page", async t => {
  const { remoteMcp, randomToken } = await import("../lib/cloud-mcp.mjs");
  const { client, close } = await createTbrainTestDatabase();
  const previous = process.env.BRAIN_SCHEMA;
  t.after(async () => {
    if (previous === undefined) delete process.env.BRAIN_SCHEMA;
    else process.env.BRAIN_SCHEMA = previous;
    await close();
  });
  process.env.BRAIN_SCHEMA = "brain_dev";
  await client.query(`with source as (insert into brain_dev.sources(kind,label) values('test','fixture') returning id),
    episode as (insert into brain_dev.episodes(source_id,raw) select id,'quartz' from source returning id)
    insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset) select id,'quartz',0,6 from episode`);
  let allowed = true, checks = 0, ranks = 0, reads = 0;
  const pool = {
    async query() { checks++; return { rows: allowed ? [{capture:false}] : [] }; },
    async connect() {
      return { release() {}, query(sql, args) {
        reads++;
        if (sql.includes("ts_rank_cd")) ranks++;
        return client.query(sql,args);
      } };
    },
  };
  const origin = "https://synthetic.invalid";
  const key = randomToken();
  const request = () => remoteMcp(new Request(origin + "/api/mcp", {
    method:"POST", headers: { Authorization:"Bearer " + key, "Content-Type":"application/json",
      Accept:"application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc:"2.0", id:1, method:"tools/call",
      params:{ name:"search_archive", arguments:{query:"quartz"} } }),
  }),pool,{TBRAIN_ORIGIN:origin});
  await client.query("begin isolation level repeatable read read only");
  const first = (await (await request()).json()).result.structuredContent;
  assert.equal(first.hits[0].text,"quartz");
  assert.deepEqual((await (await request()).json()).result.structuredContent,first);
  allowed = false;
  assert.equal((await request()).status,401);
  assert.deepEqual({checks,ranks,reads},{checks:3,ranks:1,reads:2});
  await client.query("rollback");
});

test("warm local reranking reads only the requested page and lookahead with current permissions",async t=>{
  const {client,close} = await createTbrainTestDatabase();
  t.after(close);
  await client.query(`with source as (
      insert into brain_dev.sources(kind,label) values('codex_session','private-label') returning id
    ), episodes as (
      insert into brain_dev.episodes(source_id,raw) select id,'quartz' from source,generate_series(1,28) returning id
    ) insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset,speaker)
      select id,'quartz',0,6,'tony' from episodes`);
  const cache=new Map(), reads=[];
  let scores=0;
  const db={query(sql,args){
    if (sql.includes("unnest($1::uuid[])")) reads.push(args[0].length);
    return client.query(sql,args);
  }};
  const run=(extra={})=>searchArchive(db,"brain_dev",{
    query:"my quartz",mode:"hybrid",limit:4,rerank:true,...extra,
  },{cache,embedQuery:async()=>[1,...Array(767).fill(0)],scorePassages:async(_,texts)=>{
    scores++;
    return texts.map((_,i)=>i*10);
  }});
  await client.query("begin isolation level repeatable read read only");
  const first=await run();
  assert.deepEqual(await run(),first);
  assert.deepEqual(reads,[5]);
  assert.equal(scores,1);
  const next=await run({offset:4});
  assert.equal(scores,1);
  assert.deepEqual([...first.hits,...next.hits],(await run({limit:8})).hits);
  assert.ok(!JSON.stringify([...cache]).includes("quartz"));
  await run({query:"our quartz"});
  assert.equal(scores,2);
  await client.query("commit");
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[first.hits[1].id]);
  const changed=await run();
  assert.ok(!changed.hits.some(h=>h.id===first.hits[1].id));
  assert.equal(scores,3);
});

test("reranked pages share only a sufficient prefix and keep the boundary lookahead",async t=>{
  const {client,close}=await createTbrainTestDatabase();
  t.after(close);
  await client.query(`with source as (
      insert into brain_dev.sources(kind,label) values('codex_session','synthetic') returning id
    ), episodes as (
      insert into brain_dev.episodes(source_id,raw) select id,'quartz' from source,generate_series(1,12) returning id
    ) insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset,speaker)
      select id,'quartz',i*10,i*10+6,case when i=1 then 'assistant' else 'tony' end
      from episodes,generate_series(1,5) i`);
  const cache=new Map(),reads=[];
  let ranks=0;
  const db={query(sql,args){
    if (sql.includes("ts_rank_cd")) ranks++;
    if (sql.includes("unnest($1::uuid[])")) reads.push(args[0].length);
    return client.query(sql,args);
  }};
  const models={embedQuery:async()=>[1,...Array(767).fill(0)],
    scorePassages:async(_,texts)=>texts.map((_,i)=>i/2)};
  const read=async(offset,limit,extra={})=>{
    const input={mode:"hybrid",query:"my quartz",rerank:true,per_episode:5,offset,limit,...extra};
    const result=await searchArchive(db,"brain_dev",input,{...models,cache});
    assert.deepEqual(result,await searchArchive(client,"brain_dev",input,models));
    return result;
  };
  await client.query("begin isolation level repeatable read read only");
  await read(0,5);
  await read(0,20);
  assert.equal(ranks,2); // The shallow ranking cannot supply the personal tail.
  assert.equal((await read(20,20)).next_offset,40);
  await read(0,5);
  assert.equal(ranks,2);
  assert.deepEqual(reads,[21,6]);
  await read(39,3); // Needs results beyond the saved lookahead.
  assert.equal(ranks,3);
  await read(10,20);
  assert.equal(ranks,3);
  assert.equal((await read(0,5,{role:"assistant"})).next_offset,5);
  assert.equal((await read(5,20,{role:"assistant"})).next_offset,null);
  assert.equal(ranks,4); // All 12 filtered hits fit the original shallow ranking.
  await client.query("commit");
  const first=await read(0,20);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[first.hits[0].id]);
  assert.ok(!(await read(0,5)).hits.some(h=>h.id===first.hits[0].id));
});

test("wide personal events share a 40-candidate window across pages without scoring more than twenty",async t=>{
  const {client,close}=await createTbrainTestDatabase();
  t.after(close);
  await client.query(`with source as (
      insert into brain_dev.sources(kind,label) values('codex_session','synthetic') returning id
    ), episodes as (
      insert into brain_dev.episodes(source_id,raw) select id,'quartz '||i from source,generate_series(1,40) i returning id,raw
    ) insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset,speaker)
      select id,raw,0,length(raw),'tony' from episodes`);
  const input={query:"How many quartz samples did I get?",mode:"hybrid",wide:true};
  const vector=(x,y)=>[x,y,...Array(766).fill(0)];
  const batches=[];
  const models={embedQuery:async()=>vector(1,0),scorePassages:async(_,texts)=>{
    batches.push(texts);
    return texts.map(()=>0);
  }};
  const read=(offset,limit,cache,options={})=>searchArchive(client,"brain_dev",
    {...input,rerank:true,offset,limit,...options},{...models,cache});
  const ids=[];
  for (const offset of [0,20]) ids.push(...(await read(offset,20,null,{rerank:false})).hits.map(h=>h.id));
  assert.equal(new Set(ids).size,40);
  // The last five share the opening topic of the first five. They cannot
  // qualify through query similarity because the two vectors are orthogonal.
  await client.query("update brain_dev.evidence set embedding=$1 where id=any($2::uuid[])",
    [JSON.stringify(vector(0,1)),[...ids.slice(0,5),...ids.slice(35)]]);
  await client.query("begin isolation level repeatable read read only");
  const cache=new Map();
  const short=await read(0,5,cache);
  const first=await read(0,20,cache);
  const next=await read(20,20,cache);
  assert.equal(batches.length,2);
  assert.ok(batches.every(batch=>batch.length===20));
  assert.deepEqual(short.hits,first.hits.slice(0,5));
  assert.equal(first.next_offset,20);
  assert.equal(next.next_offset,null);
  assert.deepEqual(first.hits.slice(5,10).map(h=>h.id),ids.slice(35));
  assert.deepEqual(new Set([...first.hits,...next.hits].map(h=>h.id)),new Set(ids));
  assert.deepEqual((await read(16,9,null)).hits,[...first.hits,...next.hits].slice(16,25));
  assert.deepEqual((await read(0,10,null,{role:"user"})).hits.map(h=>h.id),ids.slice(0,10));
  await client.query("rollback");
});

test("exclusive local ranking can use workers and restores vector settings before cache reuse",async t=>{
  const {client,close}=await createTbrainTestDatabase();
  t.after(close);
  await client.query(`with source as (insert into brain_dev.sources(kind,label) values('codex_session','test') returning id),
    conversation as (insert into brain_dev.episodes(source_id,raw) select id,'quartz' from source returning id)
    insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset) select id,'quartz',0,6 from conversation`);
  const setting=async()=>Number((await client.query("show hnsw.ef_search")).rows[0]["hnsw.ef_search"]);
  const base=await setting();
  const calls=[],observations=[];
  let fail=null, reusedRows;
  const observed={
    host:client.host,getTransactionStatus:()=>client.getTransactionStatus(),
    async query(sql,args){
      calls.push(sql);
      if (sql.includes("ts_rank_cd")) {
        if (fail==="missing") {
          fail=null;
          return client.query("select * from brain_dev.missing_projection");
        }
        if (fail==="error") return client.query("select 1/0");
        const readOnly=(await client.query("show transaction_read_only")).rows[0].transaction_read_only;
        observations.push([client.getTransactionStatus(),readOnly,await setting()]);
      }
      const result=await client.query(sql,args);
      if (sql.includes("unnest($1::uuid[])")) reusedRows=result.rows.length;
      return result;
    },
  };
  const input={mode:"blend",query:"quartz sample"};
  const models={exclusive:true,embedQuery:async()=>[1,...Array(767).fill(0)]};
  const cache=new Map();
  const query=()=>searchArchive(observed,"brain_dev",input,{...models,cache});
  const first=await query();
  assert.equal(first.hits[0].text,"quartz");
  assert.deepEqual(observations,[["T","on",Math.max(200,base)]]);
  const rank=calls.find(sql=>sql.includes("ts_rank_cd"));
  assert.doesNotMatch(rank,/set_config|pg_current_xact_id_if_assigned/);
  assert.equal(client.getTransactionStatus(),"I");
  assert.equal(await setting(),base);
  calls.length=0;
  assert.deepEqual(await query(),first);
  // Concurrent writers in other test databases can advance the cluster
  // snapshot. A failed stamp check must trigger a new protected ranking.
  assert.match(calls[0],/pg_current_xact_id_if_assigned/);
  assert.ok(reusedRows===0 || reusedRows===1);
  assert.equal(calls.length,reusedRows===1 ? 1 : 4);
  if (!reusedRows) {
    assert.match(calls[1],/begin read only/i);
    assert.equal(calls[2],rank);
    assert.equal(calls[3],"rollback");
  }
  // Force a different snapshot even on a quiet server.
  await client.query("update brain_dev.evidence set sender_deleted_at=now()");
  calls.length=0;
  assert.deepEqual((await query()).hits,[]);
  assert.equal(reusedRows,0);
  assert.equal(calls[2],rank);
  assert.equal(calls[3],"rollback");
  await client.query("update brain_dev.evidence set sender_deleted_at=null");
  cache.clear();
  fail="missing";
  assert.deepEqual(await query(),first);
  assert.equal(client.getTransactionStatus(),"I");
  cache.clear();
  fail="error";
  await assert.rejects(query(),{code:"22012"});
  assert.equal(client.getTransactionStatus(),"I");
  assert.equal(await setting(),base);
  fail=null;
  await client.query("begin; set local hnsw.ef_search=64");
  try {
    await client.query("update brain_dev.evidence set sender_deleted_at=now()");
    assert.deepEqual((await query()).hits,[]);
    assert.equal(await setting(),64);
    assert.equal(client.getTransactionStatus(),"T");
  } finally { await client.query("rollback"); }
  assert.deepEqual(await query(),first);
});

test("only idle exclusive connections can omit the transaction check while ranking",async()=>{
  for (const [exclusive,status,host,mode,parallel,transaction] of [
    [true,"I","localhost","episodes",true,false],
    [true,"I","db.invalid","literal",true,false],
    [true,"I","db.invalid","blend",false,false],
    [false,"I","127.0.0.1","blend",false,false],
    [true,"T","localhost","blend",false,false],
    [true,null,"localhost","episodes",false,false],
    [true,"I","/tmp/postgres","hybrid",true,true],
  ]) {
    const calls=[];
    const db={host,getTransactionStatus:()=>status,query:async sql=>{calls.push(sql);return {rows:[]};}};
    await searchArchive(db,"brain_dev",{mode,query:"rare term"},
      {exclusive,cache:new Map(),embedQuery:async()=>[1,...Array(767).fill(0)]});
    assert.equal(calls.length,transaction?3:1);
    const rank=calls.find(sql=>sql.includes("ts_rank_cd"));
    assert.equal(!/set_config|pg_current_xact_id_if_assigned/.test(rank),parallel);
  }
});

// Equal lengths and ordered IDs place selected turns on later pages.
async function quartzHistory(t,turn,episodes,match,other) {
  assert.equal(match.length,other.length);
  const {client,close}=await createTbrainTestDatabase();
  t.after(close);
  await client.query(`with source as (
      insert into brain_dev.sources(kind,label) values('codex_session','synthetic') returning id
    ), episodes as (
      insert into brain_dev.episodes(source_id,raw) select id,'quartz' from source,generate_series(1,12) returning id
    ), numbered as (
      select id,i,row_number() over(partition by i order by id) as n
      from episodes,generate_series(1,5) i
    ) insert into brain_dev.evidence(id,episode_id,quote,start_offset,end_offset,speaker)
      select (lpad(i::text,8,'0')||'-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,id,
        case when i=$1 and n=any($2::int[]) then $3::text else $4::text end,
        i*20,i*20+$5,'tony' from numbered`,[turn,episodes,match,other,match.length]);
  return client;
}

test("recommendation pages consider forty on short reads and retain stable cache boundaries",async t=>{
  const client=await quartzHistory(t,3,[5,6],"I prefer quartz","I review quartz");
  const models={embedQuery:async()=>[1,...Array(767).fill(0)],
    scorePassages:async(_,texts)=>{assert.equal(texts.length,20);return texts.map(()=>0);}};
  const cache=new Map();
  const read=(offset,limit,options={},saved=cache)=>searchArchive(client,"brain_dev",
    {query:"Can you recommend quartz for me?",mode:"hybrid",per_episode:5,rerank:true,offset,limit,...options},
    {...models,cache:saved});
  await client.query("begin isolation level repeatable read read only");
  // Equal lengths and deterministic IDs put both preferences beyond the
  // model batch, inside the second page of ordinary hybrid results.
  const second=await read(20,20,{rerank:false},null);
  assert.equal(second.hits.filter(h=>h.text==="I prefer quartz").length,2);
  const short=await read(0,5);
  assert.deepEqual(short.hits.slice(3).map(h=>h.text),["I prefer quartz","I prefer quartz"]);
  const hits=[];
  for (const offset of [0,20,40]) hits.push(...(await read(offset,20)).hits);
  assert.equal(new Set(hits.map(h=>h.id)).size,60);
  assert.deepEqual(short.hits,hits.slice(0,5));
  for (const offset of [0,4,9,19,34,39,40]) {
    assert.deepEqual((await read(offset,7,{},null)).hits,hits.slice(offset,offset+7));
  }
  assert.deepEqual((await read(0,5,{role:"assistant"})).hits,[]);
  await client.query("commit");
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[short.hits[3].id]);
  assert.ok(!(await read(0,5)).hits.some(h=>h.id===short.hits[3].id));
});

test("age evidence beyond forty has the same rank on short, cached and overlapping pages",async t=>{
  const client=await quartzHistory(t,4,[7],"I turned 34 quartz","I tested 34 quartz");
  let calls=0;
  const models={embedQuery:async()=>[1,...Array(767).fill(0)],
    scorePassages:async(_,texts)=>{calls++;assert.equal(texts.length,20);return texts.map(()=>0);}};
  const cache=new Map();
  const read=(offset,limit,options={},saved=cache)=>searchArchive(client,"brain_dev",
    {query:"How old was I when I found quartz?",mode:"hybrid",per_episode:12,rerank:true,offset,limit,...options},
    {...models,cache:saved});
  await client.query("begin isolation level repeatable read read only");
  const last=await read(40,20,{rerank:false},null);
  const pos=last.hits.findIndex(h=>h.text==="I turned 34 quartz");
  assert.ok(pos>=0 && pos<10,String(pos));
  const first=await read(0,5);
  assert.equal(first.hits[4].text,"I turned 34 quartz");
  assert.match(first.coverage,/orders up to 50/);
  const hits=[];
  for (const offset of [0,10,20,30,40]) {
    const page=await read(offset,10);
    hits.push(...page.hits);
    assert.equal(page.next_offset,offset+10);
  }
  assert.equal(calls,1);
  const end=await read(50,10);
  assert.equal(end.next_offset,null);
  hits.push(...end.hits);
  assert.equal(new Set(hits.map(h=>h.id)).size,60);
  for (const offset of [0,3,18,37,40,45,49,50]) {
    assert.deepEqual((await read(offset,8,{},null)).hits,hits.slice(offset,offset+8));
  }
  assert.deepEqual((await read(0,5,{role:"assistant"})).hits,[]);
  await client.query("commit");
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[first.hits[4].id]);
  assert.ok(!(await read(0,5)).hits.some(h=>h.id===first.hits[4].id));
});

test("price comparisons protect user openings even without an event question",async t=>{
  const client=await quartzHistory(t,4,[1,2],"I paid $44 quartz","I paid 144 quartz");
  const input={query:"Which quartz cost me more money?",mode:"hybrid",per_episode:5,rerank:true,limit:5};
  const models={embedQuery:async()=>[1,...Array(767).fill(0)],scorePassages:async(_,texts)=>texts.map(()=>0)};
  const original=await searchArchive(client,"brain_dev",{...input,query:"Which quartz cost me money?"},models);
  const updated=await searchArchive(client,"brain_dev",input,models);
  assert.deepEqual(updated.hits.map(h=>h.episode_id),original.hits.map(h=>h.episode_id));
  const replacement=updated.hits.findIndex(h=>h.text==="I paid $44 quartz");
  assert.ok(replacement>0);
  const id=original.hits[replacement].id;
  await client.query("update brain_dev.evidence set start_offset=0,end_offset=17 where id=$1",[id]);
  const guarded=await searchArchive(client,"brain_dev",input,models);
  assert.equal(guarded.hits[replacement].id,id);
});

test("hybrid search sends native pgvector bytes and isolates cache keys by vector",async t=>{
  const {client,close}=await createTbrainTestDatabase();
  t.after(close);
  const vector=Float32Array.from({length:768},(_,i)=>(i%7-3)/11);
  const inverted=vector.map(v=>-v);
  await client.query(`with source as (
      insert into brain_dev.sources(kind,label) values('codex_session','vectors') returning id
    ), ep as (
      insert into brain_dev.episodes(source_id,raw) select id,'first second' from source returning id
    ) insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset,speaker,embedding)
      select id,'first',0,5,'tony',$1::vector from ep
      union all select id,'second',6,12,'tony',$2::vector from ep`,
    [vector,inverted].map(v=>JSON.stringify([...v])));
  const cache=new Map();
  let reads=0;
  const observed={async query(sql,args){
    if (args.length>=11) {
      const bytes=args[10];
      assert.ok(Buffer.isBuffer(bytes));
      assert.equal(bytes.length,3076);
      const expected=reads++ ? inverted : vector;
      const {rows}=await client.query("select vector_send($1::vector) as bytes",[JSON.stringify([...expected])]);
      assert.deepEqual(bytes,rows[0].bytes);
    }
    return client.query(sql,args);
  }};
  await client.query("begin isolation level repeatable read read only");
  const run=v=>searchArchive(observed,"brain_dev",{query:"unrelated",mode:"passages"},{cache,embedQuery:async()=>v});
  for (const [v,text] of [[vector,"first"],[[...vector],"first"],[inverted,"second"],[vector,"first"]]) {
    const {hits}=await run(v);
    assert.deepEqual(hits.map(r=>r.text),[text]);
  }
  assert.equal(reads,2);
  for (const v of [[],Array(768).fill(0),[NaN,...vector.slice(1)],Array(768).fill(1e100),Array(768).fill(1e-100)]) {
    await assert.rejects(run(v),{code:"unavailable"});
  }
  assert.equal(reads,2);
  await client.query("rollback");
});

test("withdrawals and redaction markers leave keyword results and recall before pagination",async t=>{
  const {client,close}=await createTbrainTestDatabase();
  t.after(close);
  const source=randomUUID(),episode=randomUUID(),cache=new Map();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Synthetic')",[source]);
  await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'Synthetic')",[episode,source]);
  const insert=async (pos,text,reason=null)=>(await client.query(`
    insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset,redaction_reason)
    values($1,$2,'tony',$3::int,$3::int+length($2),$4) returning id`,[episode,text,pos,reason])).rows[0].id;
  const removed=await insert(0,"jasperwithdraw jasperwithdraw quartz quartz quartz");
  const retained=await insert(100,"quartz");
  await insert(200,"[REDACTED:jasperhidden]","jasperhidden");
  const find=(query,mode,source_id)=>searchArchive(client,"brain_dev",{query,mode,source_id,limit:1},{cache});
  for (const mode of ["literal","episodes","exact"]) {
    assert.equal((await find("jasperwithdraw",mode,source)).hits[0].id,removed);
  }
  const {recall}=await import("../scripts/recall.mjs");
  const ask=query=>recall(query,{client,schema:"brain_dev",layer:"evidence",embedQuery:async()=>null});
  assert.ok((await ask("jasperwithdraw")).hits.length);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[removed]);
  for (const mode of ["literal","episodes","exact"]) for (const scope of [source,null]) {
    for (const query of ["jasperwithdraw","jasperhidden"]) assert.deepEqual((await find(query,mode,scope)).hits,[]);
    const page=await find("quartz",mode,scope);
    assert.deepEqual(page.hits.map(h=>h.id),[retained]);
    assert.equal(page.next_offset,null);
  }
  for (const query of ["jasperwithdraw","jasperhidden"]) assert.deepEqual((await ask(query)).hits,[]);
});
