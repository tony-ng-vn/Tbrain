import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";

// Only call with a newly created disposable test database.
export async function seedSessions(client,file,{second=false}={}) {
  const bytes=readFileSync(file);
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442");
  const sessions=new Map();
  for (const row of JSON.parse(bytes)) {
    for (const [i,turns] of row.haystack_sessions.entries()) sessions.set(row.haystack_session_ids[i],turns);
    if (sessions.size>=(second?4000:2000)) break;
  }
  const selected=[...sessions].slice(second?2000:0,second?4000:2000);
  assert.equal(selected.length,2000);
  await client.query("set search_path=brain_dev,public");
  const {rows:[source]}=await client.query("insert into brain_dev.sources(kind,label) values('codex_session','Public fixture') returning id");
  const passages=[];
  for (const [id,turns] of selected) {
    let start=0;
    for (const {role,content} of turns) {
      if (content.trim()) passages.push({id,start,stop:start+content.length,content,speaker:role==="user"?"tony":role});
      start+=content.length+1;
    }
  }
  await client.query(`insert into brain_dev.episodes(id,source_id,raw)
    select md5(key)::uuid,$1,'Public fixture' from unnest($2::text[]) k(key)`,
  [source.id,selected.map(([id])=>id)]);
  for (let i=0;i<passages.length;i+=1000) {
    await client.query(`insert into brain_dev.evidence(id,episode_id,start_offset,end_offset,quote,speaker)
      select md5(id||':'||start)::uuid,md5(id)::uuid,start,stop,content,speaker
      from jsonb_to_recordset($1) p(id text,start integer,stop integer,content text,speaker text)`,
    [JSON.stringify(passages.slice(i,i+1000))]);
  }
  await client.query("analyze brain_dev.evidence");
  return passages;
}
