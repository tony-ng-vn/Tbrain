import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {isolatedDatabase} from "./helpers/tbrain-database.mjs";
import {searchArchive} from "../scripts/lib/tbrain-store.mjs";
import {exploreArchive} from "../scripts/lib/archive-explore.mjs";

test("repeating one word cannot crowd a two-clue message out of the candidate pool",async t=>{
  const {client}=await isolatedDatabase(t);
  const source=randomUUID(),episode=randomUUID(),id=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'test','Synthetic')",[source]);
  await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'Synthetic')",[episode,source]);
  const repeated="quartz quartz quartz quartz";
  await client.query(`insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset)
    select $1,$2,i*40,i*40+length($2) from generate_series(1,600) i`,[episode,repeated]);
  const query="quartz cobalt";
  await client.query(`insert into brain_dev.evidence(id,episode_id,quote,start_offset,end_offset)
    values ($1,$2,$3,0,length($3))`,[id,episode,query]);
  const cache=new Map();
  const run=opts=>searchArchive(client,"brain_dev",{query,mode:"messages",limit:5,...opts},{cache});
  const broad=await run({});
  assert.equal(broad.hits[0].id,id);
  assert.equal(broad.next_offset,5);
  assert.deepEqual(await run({}),broad);
  const next=await run({offset:5});
  assert.ok(next.hits.every(h=>!broad.hits.some(v=>v.id===h.id)));
  const page=await exploreArchive(client,"brain_dev",{searches:[
    {query,mode:"messages",limit:5,episode_id:episode},
    {query,mode:"literal"},{query,mode:"exact"},
  ]});
  for (const part of page.pages) assert.equal(page.passages[part.matches[0]].id,id);
  assert.equal((await run({keyword_filter:"-cobalt"})).hits.some(h=>h.id===id),false);
  await client.query("update brain_dev.evidence set sender_deleted_at=now() where id=$1",[id]);
  const visible=await run({});
  assert.equal(visible.hits.length,5);
  assert.ok(visible.hits.every(h=>h.text===repeated));
});

test("a rare identifier can outrank repeated common clues on a full message shortlist",async t=>{
  const {client}=await isolatedDatabase(t);
  const source=randomUUID(),episode=randomUUID();
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'test','Synthetic')",[source]);
  await client.query("insert into brain_dev.episodes(id,source_id,raw) values($1,$2,'Synthetic')",[episode,source]);
  await client.query(`insert into brain_dev.evidence(episode_id,quote,start_offset,end_offset)
    select $1,quote,i*40,i*40+length(quote) from (
      select i,case when i<=90 then 'cobalt1'
        when i<=300 then 'quartz2 quartz2 quartz2' else 'glass3 glass3 glass3' end as quote
      from generate_series(1,512) i
    ) turns`,[episode]);
  const request={episode_id:episode,query:"cobalt1 quartz2 glass3",mode:"messages",limit:5};
  const page=await searchArchive(client,"brain_dev",request);
  assert.equal(page.hits.length,5);
  assert.ok(page.hits.every(h=>h.text==="cobalt1"));
  const filtered=await searchArchive(client,"brain_dev",{...request,keyword_filter:"quartz2"});
  assert.equal(filtered.hits.length,5);
  assert.ok(filtered.hits.every(h=>h.text==="quartz2 quartz2 quartz2"));
});
