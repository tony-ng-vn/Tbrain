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
    insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset) select id,'quartz',n*10,n*10+6 from episode cross join generate_series(0,2) n`);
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
  const request = (args={}) => remoteMcp(new Request(origin + "/api/mcp", {
    method:"POST", headers: { Authorization:"Bearer " + key, "Content-Type":"application/json",
      Accept:"application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc:"2.0", id:1, method:"tools/call",
      params:{ name:"search_archive", arguments:{query:"quartz",...args} } }),
  }),pool,{TBRAIN_ORIGIN:origin});
  await client.query("begin isolation level repeatable read read only");
  const first = (await (await request()).json()).result.structuredContent;
  assert.equal(first.hits[0].text,"quartz");
  assert.deepEqual((await (await request()).json()).result.structuredContent,first);
  const args = {mode:"messages",limit:1};
  const head = (await (await request(args)).json()).result.structuredContent;
  assert.equal(head.next_offset,1);
  const tail = (await (await request({...args,offset:head.next_offset})).json()).result.structuredContent;
  assert.notEqual(head.hits[0].id,tail.hits[0].id);
  assert.equal(tail.next_offset,2);
  allowed = false;
  assert.equal((await request({...args,offset:tail.next_offset})).status,401);
  assert.deepEqual({checks,ranks,reads},{checks:5,ranks:2,reads:4});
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
  const ask=query=>recall(query,{client,schema:"brain_dev",layer:"evidence"});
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

test("message and episode continuations share ranked IDs but fetch only the requested page",async t=>{
  const {client,close}=await createTbrainTestDatabase();
  t.after(close);
  const source=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Synthetic')",[source]);
  await client.query(`with sessions as (
      insert into brain_dev.episodes(source_id,raw) select $1,'quartz '||n from generate_series(1,64) n
      returning id,raw
    ) insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset)
    select id,raw,'tony',0,length(raw) from sessions`,[source]);
  for (const args of [{mode:"messages"},{mode:"episodes"},{mode:"episodes",per_episode:5}]) {
    const cache=new Map();
    let ranks=0,calls=0;
    const observed={async query(sql,params) {
      calls++;
      if (sql.includes("ts_rank_cd")) ranks++;
      const result=await client.query(sql,params);
      if (calls===1) {
        assert.equal(result.rows.length,2);
        assert.equal(result.rows[0].ranked_ids.length,41);
      }
      return result;
    }};
    const read=async extra=>{
      const input={query:"quartz",source_id:source,...args,...extra};
      const page=await searchArchive(observed,"brain_dev",input,{cache});
      assert.deepEqual(page,await searchArchive(client,"brain_dev",input));
      return page;
    };
    await client.query("begin isolation level repeatable read read only");
    const first=await read({limit:1});
    const second=await read({limit:9,offset:first.next_offset,view:"compact",context:1});
    assert.equal(second.next_offset,10);
    await read({limit:20,offset:20});
    assert.equal(ranks,1);
    assert.equal(calls,3);
    assert.equal(cache.size,1);
    assert.ok(!JSON.stringify([...cache]).includes("quartz"));
    assert.ok([...cache.values()].every(r=>r.ids.length<=41));
    await read({limit:20,offset:21});
    await read({limit:2,offset:22});
    assert.equal(ranks,2);
    const end=await read({limit:20,offset:60});
    assert.equal(end.hits.length,4);
    assert.equal(end.next_offset,null);
    assert.deepEqual((await read({offset:64})).hits,[]);
    await read({limit:1,role:"user"});
    await read({limit:1,episode_id:first.hits[0].episode_id});
    assert.equal(ranks,6);
    await client.query("commit");
    const withdrawn=second.hits[0].id;
    await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[withdrawn]);
    const refreshed=await read({offset:1,limit:9});
    assert.ok(refreshed.hits.every(h=>h.id!==withdrawn));
    assert.equal(ranks,7);
    await client.query("update brain_dev.evidence set sender_deleted_at=null where id=$1",[withdrawn]);
  }
});

test("one positive term reuses shortlist scores and preserves the multi-term order",async t=>{
  const {client,close}=await createTbrainTestDatabase();
  t.after(close);
  const source=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Synthetic')",[source]);
  await client.query(`with sessions as (
      insert into brain_dev.episodes(source_id,raw) select $1,'session '||n from generate_series(1,12) n
      returning id,raw
    ) insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset)
    select id,txt,case when i=1 then 'tony' else 'assistant' end,100*i,100*i+length(txt)
    from sessions cross join generate_series(1,3) i
    cross join lateral (select repeat('quartz ',i)||raw as txt) q`,[source]);
  for (const args of [{mode:"messages"},{mode:"episodes"},{mode:"episodes",per_episode:3}]) {
    let statement;
    const reader={query(sql,params){statement=sql;return client.query(sql,params);}};
    const input={...args,query:"my quartz",source_id:source,offset:2,limit:7};
    const page=await searchArchive(reader,"brain_dev",input);
    assert.equal(page.hits.length,7);
    assert.doesNotMatch(statement,/ts_rank_cd\(e\.fts,t\.term\)/);
    const reference=await searchArchive(client,"brain_dev",{...input,query:"my quartz absentword"});
    assert.deepEqual(page,reference);
  }
});
