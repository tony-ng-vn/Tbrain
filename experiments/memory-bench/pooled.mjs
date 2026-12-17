// The published comparison is flat. Only the separate shortlist trial
// receives conversation boundaries. No task, persona or relevance labels enter SQL.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {readEvidence,searchArchive} from "../../scripts/lib/tbrain-store.mjs";
import {createTbrainTestDatabase} from "../../tests/helpers/tbrain-database.mjs";

const [file,split,depth,trial="plain"]=process.argv.slice(2);
const {messages,questions,conversations}=JSON.parse(readFileSync(file));
assert.equal(messages.length,21094);
assert.equal(questions.length,360);
assert.equal(questions.flatMap(q=>q[2]).length,431);
assert.ok(["dev","reserved","all"].includes(split));
assert.ok(["plain","user","updates","shortlist"].includes(trial));
assert.equal(Boolean(conversations),trial==="shortlist");
if (conversations) assert.equal(conversations.length,messages.length);
const changes="instead changed change switched updated actually decided anymore replaced finally recently cancelled revised moved currently now stopped started bought got different going ended new".split(" ").join(" OR ");
const k=Number(depth);
assert.ok([10,50].includes(k));
function uuid(key) {
  const h=createHash("sha256").update(key).digest("hex");
  return [h.slice(0,8),h.slice(8,12),"4"+h.slice(13,16),"8"+h.slice(17,20),h.slice(20,32)].join("-");
}
const source=uuid("pooled");
const records=new Map();
const passages=messages.map(([title,text],i)=>{
  assert.ok(["User","Assistant"].includes(title));
  const quote=title+"\n"+text;
  const episode=uuid("record-"+(conversations?.[i]??i));
  const start=records.has(episode) ? records.get(episode)+"\n" : "";
  records.set(episode,start+quote);
  return {id:uuid("message-"+i),episode,quote,pos:start.length,n:start.length+quote.length,
    speaker:title==="User" ? "tony" : "assistant"};
});
const positions=new Map(passages.map((p,i)=>[p.id,i]));
const {client,close}=await createTbrainTestDatabase();
try {
  await client.query("set search_path=brain_dev,public");
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','Benchmark')",[source]);
  await client.query(`insert into brain_dev.episodes(id,source_id,raw)
    select episode,$1,quote from jsonb_to_recordset($2) x(episode uuid,quote text)`,[source,JSON.stringify(Array.from(records,([episode,quote])=>({episode,quote})))]);
  await client.query(`insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset)
    select id,episode,quote,speaker,pos,n from jsonb_to_recordset($1)
      x(id uuid,episode uuid,quote text,speaker text,pos int,n int)`,[JSON.stringify(passages)]);
  await client.query("analyze brain_dev.evidence; analyze brain_dev.episodes");
  const reopened=new Set();
  async function search(query,options,depth=k) {
    const ranks=[];
    while (ranks.length<depth) {
      const limit=Math.min(20,depth-ranks.length);
      const page=await searchArchive(client,"brain_dev",{query,mode:"messages",limit,offset:ranks.length,...options});
      for (const hit of page.hits) {
        const i=positions.get(hit.id),p=passages[i];
        assert.ok(p && !ranks.includes(i));
        assert.equal(hit.episode_id,p.episode);
        if (options.episode_ids) assert.ok(options.episode_ids.includes(p.episode));
        assert.equal(hit.speaker,p.speaker);
        assert.equal(hit.text,p.quote);
        assert.equal(hit.read.arguments.id,p.id);
        if (!reopened.has(i)) {
          const {evidence}=await readEvidence(client,"brain_dev",{...hit.read.arguments,context:0});
          assert.equal(evidence.id,p.id);
          assert.equal(evidence.text,p.quote);
          reopened.add(i);
        }
        ranks.push(i);
      }
      if (page.next_offset===null) break;
      assert.equal(page.next_offset,ranks.length);
      assert.equal(page.hits.length,limit);
    }
    return ranks;
  }
  for (const [index,[task,query,gold]] of questions.entries()) {
    if (split!=="all" && (split==="dev")!==(index%60<20)) continue;
    if (conversations) {
      const leads=await search(query,{mode:"episodes"},8);
      const episode_ids=leads.map(i=>passages[i].episode);
      assert.equal(new Set(episode_ids).size,leads.length);
      const broad=await search(query,{});
      const scoped=leads.length ? await search(query,{episode_ids}) : [];
      console.log(JSON.stringify({index,task,gold,leads,broad,scoped}));
      continue;
    }
    if (trial!=="plain" && task!=="changing_evidence") continue;
    const options=trial==="plain" ? {} : {role:"user",...(trial==="updates" && {keyword_filter:changes})};
    const ranks=await search(query,options);
    console.log(JSON.stringify({index,task,gold,ranks}));
  }
  console.error({reopened:reopened.size});
} finally { await close(); }
