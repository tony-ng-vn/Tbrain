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
if (transfer) assert.ok(["audit","rounds","unseen"].includes(trial));
assert.equal(messages.length,transfer?20264:21094);
assert.equal(questions.length,360);
assert.equal(questions.flatMap(q=>q[2]).length,transfer?422:431);
assert.ok(["dev","reserved","all"].includes(split));
assert.ok(["plain","user","updates","shortlist","browse","audit","rounds","unseen"].includes(trial));
assert.equal(Boolean(conversations),["shortlist","browse","rounds","unseen"].includes(trial));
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
  if (conversations) passages.forEach(({episode,speaker},i)=>{
    if (speaker!=="tony") return;
    if (!users.has(episode)) users.set(episode,[]);
    users.get(episode).push(i);
  });
  const reopened=new Set();
  async function reopen(i,args={id:passages[i].id}) {
    if (reopened.has(i)) return;
    let text="";
    for (;;) {
      const {evidence}=await readEvidence(client,"brain_dev",{...args,text_offset:text.length,context:0});
      assert.equal(evidence.id,passages[i].id);
      assert.equal(evidence.text_offset,text.length);
      text+=evidence.text;
      if (evidence.next_text_offset===null) break;
      assert.ok(evidence.text.length);
      assert.equal(evidence.next_text_offset,text.length);
    }
    assert.equal(text,passages[i].quote);
    reopened.add(i);
  }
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
        assert.equal(hit.text,p.quote.slice(0,4000));
        assert.equal(hit.text_length,p.quote.length);
        assert.equal(hit.text_truncated,p.quote.length>4000);
        assert.equal(hit.read.arguments.id,p.id);
        await reopen(i,hit.read.arguments);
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
      for (const i of items) await reopen(i);
      result[name]={ranks,ms,bytes:Buffer.byteLength(JSON.stringify(page)),partial:page.passages.filter(p=>p.text_length!=null).length};
    }
    assert.deepEqual(result.mixed.ranks.slice(0,20),result.ranked.ranks.slice(0,20));
    assert.ok(result.next.ranks.every(i=>!result.ranked.ranks.includes(i)));
    assert.deepEqual(result.browse.ranks.slice(0,k),result.ranked.ranks.slice(0,k));
    assert.deepEqual(result.filtered.ranks.slice(0,k),result.ranked.ranks.slice(0,k));
    return result;
  }

  // Time just the follow-up, using the same leads in both arms. Keep
  // public text outside the repo and count tokens after all calls finish.
  const previous=trial==="rounds" && (await import(pathToFileURL(base+"/scripts/lib/archive-explore.mjs"))).exploreArchive;
  async function compareRounds(leads,width,index,prior) {
    const episode_ids=leads.slice(0,width).map(i=>passages[i].episode);
    const groups=episode_ids.map(id=>users.get(id)??[]);
    const per=40/width;
    const slots=episode_ids.length*per;
    // The first page already gave the caller each ID, episode and speaker.
    const overlap=prior?.filter(i=>episode_ids.includes(passages[i].episode) && passages[i].speaker==="tony")??[];

    const result={};
    for (const shared of index%2 ? [true,false] : [false,true]) {
      const requests=[];
      const add=searches=>requests.push({view:"cited",text_limit:1600,searches});
      const skip=shared ? overlap : [];
      const turns=skip.length ? groups.map(g=>g.filter(i=>!skip.includes(i))) : groups;
      const expected=Array.from({length:slots+1},(_,i)=>turns.map(g=>g[i]).filter(v=>v!=null)).flat();
      if (shared || prior) add([{mode:"browse",episode_ids,role:"user",limit:slots,
        ...(skip.length && {exclude_evidence_ids:skip.map(i=>passages[i].id)})}]);
      else for (let j=0;j<episode_ids.length;j+=8) {
        add(episode_ids.slice(j,j+8).map(episode_id=>({mode:"browse",episode_id,role:"user",limit:per})));
      }
      const ranks=[],responses=[];
      let ms=0,partial=0;
      for (const request of requests) {
        const start=performance.now();
        const page=await (shared||prior?exploreArchive:previous)(client,"brain_dev",request);
        ms+=performance.now()-start;
        responses.push(page);
        for (const [j,part] of page.pages.entries()) {
          const ids=part.matches.map(n=>{
            const p=page.passages[n],i=positions.get(p.id),original=passages[i];
            assert.equal(original.episode,page.episodes[p.episode].episode_id);
            assert.equal(p.role,"user");
            assert.equal(original.speaker,p.speaker);
            assert.equal(original.quote.slice(p.text_offset,p.text_offset+1600),p.text);
            if (p.text_length!=null) partial++;
            return i;
          });
          const {episode_id,limit}=request.searches[j];
          const all=shared || prior ? expected : users.get(episode_id)??[];
          assert.deepEqual(ids,all.slice(0,limit));
          assert.equal(part.next_offset,all.length>limit?limit:null);
          ranks.push(...ids);
        }
      }
      result[shared?"shared":"fixed"]={ranks,ms,partial,requests,responses};
    }
    const seen=new Set(result.shared.ranks);
    if (prior) for (const i of result.fixed.ranks) seen.add(i);
    else assert.ok(result.fixed.ranks.every(i=>seen.has(i)));
    for (const i of seen) await reopen(i);
    return result;
  }

  for (const [index,[task,query,gold]] of questions.entries()) {
    if (split!=="all" && (split==="dev")!==(index%60<20)) continue;
    if (conversations) {
      if (trial==="rounds") {
        const leads=await search(query,{mode:"episodes"},40);
        assert.ok(leads.length);
        for (const width of [4,10,40]) {
          const pages=await compareRounds(leads,width,index);
          console.log(JSON.stringify({index,width,gold,leads,...pages}));
        }
        continue;
      }
      const leads=await search(query,{mode:"episodes"},8);
      const episode_ids=leads.map(i=>passages[i].episode);
      assert.equal(new Set(episode_ids).size,leads.length);
      if (trial==="unseen") {
        const prior=await search(query,{episode_ids},40);
        const {fixed,shared}=await compareRounds(leads,4,index,prior);
        const summary=({ranks,ms,partial,requests,responses})=>({ranks,ms,partial,
          bytes:Buffer.byteLength(JSON.stringify(requests[0]))+Buffer.byteLength(JSON.stringify(responses[0]))});
        console.log(JSON.stringify({index,task,gold,leads,prior,before:summary(fixed),after:summary(shared)}));
        continue;
      }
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
