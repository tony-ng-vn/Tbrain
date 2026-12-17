// The published comparison is flat. Only the separate follow-up trials
// receive conversation boundaries. No task, persona or relevance labels enter SQL.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {z} from "zod";
import {pathToFileURL} from "node:url";
import {readFileSync} from "node:fs";
import {exploreArchive} from "../../scripts/lib/archive-explore.mjs";
import {readEvidence,archiveTables,archiveSearchShape} from "../../scripts/lib/tbrain-store.mjs";
import {createTbrainTestDatabase} from "../../tests/helpers/tbrain-database.mjs";

const [file,split,depth,trial="plain",base]=process.argv.slice(2);
const {searchArchive,archiveRanking}=base
  ? await import(pathToFileURL(base+"/scripts/lib/tbrain-store.mjs"))
  : await import("../../scripts/lib/tbrain-store.mjs");
const {messages,questions,conversations,transfer}=JSON.parse(readFileSync(file));
if (transfer) assert.equal(trial,"audit");
assert.equal(messages.length,transfer?20264:21094);
assert.equal(questions.length,360);
assert.equal(questions.flatMap(q=>q[2]).length,transfer?422:431);
assert.ok(["dev","reserved","all"].includes(split));
assert.ok(["plain","user","updates","shortlist","browse","audit"].includes(trial));
assert.equal(Boolean(conversations),["shortlist","browse"].includes(trial));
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
  const users=new Map();
  if (trial==="browse") passages.forEach(({episode,speaker},i)=>{
    if (speaker!=="tony") return;
    if (!users.has(episode)) users.set(episode,[]);
    users.get(episode).push(i);
  });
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
  // Rotate the same alternatives for every question. Labels only enter
  // the output after all six requests and their readbacks have finished.
  async function compareBrowsing(query,episode_ids,trialNumber) {
    assert.equal(k,10);
    assert.ok(episode_ids.length>=3);
    const main={mode:"messages",query,episode_ids,limit:k};
    const follow=(mode,n=3,limit=k)=>episode_ids.slice(0,n).map(episode_id=>({
      mode,episode_id,role:"user",limit,...(mode==="messages" && {query}),
    }));
    const variants={
      ranked:[{...main,limit:40}],
      filtered:[main,...follow("messages")],
      browse:[main,...follow("browse")],
      mixed:[{...main,limit:20},...follow("browse",4,5)],
      next:[{...main,limit:40,offset:40}],
      turns:follow("browse",4),
    };
    const result={};
    const names=Object.keys(variants);
    for (let j=0;j<names.length;j++) {
      const name=names[(trialNumber+j)%names.length];
      const searches=variants[name];
      const start=performance.now();
      const page=await exploreArchive(client,"brain_dev",{searches,view:"cited",text_limit:1600});
      const ms=performance.now()-start;
      const items=page.passages.map(p=>{
        const i=positions.get(p.id),original=passages[i];
        assert.equal(original.episode,page.episodes[p.episode].episode_id);
        assert.equal(original.speaker,p.speaker);
        assert.equal(original.quote.slice(p.text_offset,p.text_offset+1600),p.text);
        assert.ok(episode_ids.includes(original.episode));
        return i;
      });
      const ranks=page.pages.flatMap((part,j)=>{
        const ids=part.matches.map(n=>items[n]);
        if (searches[j].role) for (const i of ids) {
          assert.equal(passages[i].episode,searches[j].episode_id);
          assert.equal(passages[i].speaker,"tony");
        }
        if (searches[j].mode==="browse") {
          const {episode_id,limit}=searches[j];
          const all=users.get(episode_id)??[];
          assert.deepEqual(ids,all.slice(0,limit));
          assert.equal(part.next_offset,all.length>limit?limit:null);
        }
        return ids;
      });
      assert.ok(ranks.length<=40);
      for (const i of items) if (!reopened.has(i)) {
        const {evidence}=await readEvidence(client,"brain_dev",{id:passages[i].id,context:0});
        assert.equal(evidence.id,passages[i].id);
        assert.equal(evidence.text,passages[i].quote);
        reopened.add(i);
      }
      result[name]={ranks,ms,bytes:Buffer.byteLength(JSON.stringify(page)),partial:page.passages.filter(p=>p.text_length!=null).length};
    }
    assert.deepEqual(result.mixed.ranks.slice(0,20),result.ranked.ranks.slice(0,20));
    assert.ok(result.next.ranks.every(i=>!result.ranked.ranks.includes(i)));
    assert.deepEqual(result.browse.ranks.slice(0,k),result.ranked.ranks.slice(0,k));
    assert.deepEqual(result.filtered.ranks.slice(0,k),result.ranked.ranks.slice(0,k));
    return result;
  }

  for (const [index,[task,query,gold]] of questions.entries()) {
    if (split!=="all" && (split==="dev")!==(index%60<20)) continue;
    if (conversations) {
      const leads=await search(query,{mode:"episodes"},8);
      const episode_ids=leads.map(i=>passages[i].episode);
      assert.equal(new Set(episode_ids).size,leads.length);
      if (trial==="browse") {
        const pages=await compareBrowsing(query,episode_ids,index);
        console.log(JSON.stringify({index,task,gold,leads,...pages}));
        continue;
      }
      const broad=await search(query,{});
      const scoped=leads.length ? await search(query,{episode_ids}) : [];
      console.log(JSON.stringify({index,task,gold,leads,broad,scoped}));
      continue;
    }
    if (trial==="audit") {
      // Inspect the real shortlist in a separate statement. The fixture has
      // one visible message per episode and no source, role or date filters.
      const ranks=await search(query,{});
      const request=z.strictObject(archiveSearchShape).parse({mode:"messages",query,limit:10});
      const {params,prefix,page}=archiveRanking(archiveTables("brain_dev"),request);
      const {rows}=await client.query(`with ${prefix}${page}
        select e.id,c.id is not null as shortlisted,p.score
        from brain_dev.evidence e left join candidates c on c.id=e.id
        left join page p on p.id=e.id
        where e.fts @@ websearch_to_tsquery('english',$1)
        order by p.score desc nulls last,e.id`,params);
      const candidates=rows.filter(r=>r.shortlisted).map(r=>positions.get(r.id));
      assert.equal(candidates.length,Math.min(512,rows.length));
      assert.deepEqual(candidates.slice(0,10),ranks.slice(0,10));
      const matching=rows.map(r=>positions.get(r.id));
      console.log(JSON.stringify({index,task,gold,ranks,candidates,matched:gold.filter(i=>matching.includes(i))}));
      continue;
    }
    if (trial!=="plain" && task!=="changing_evidence") continue;
    const options=trial==="plain" ? {} : {role:"user",...(trial==="updates" && {keyword_filter:changes})};
    const ranks=await search(query,options);
    console.log(JSON.stringify({index,task,gold,ranks}));
  }
  console.error({reopened:reopened.size});
} finally { await close(); }
