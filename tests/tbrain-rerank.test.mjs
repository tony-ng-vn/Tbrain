import test from "node:test";
import assert from "node:assert/strict";
import { cachedScorer, rerankArchive } from "../scripts/lib/archive-rerank.mjs";

test("reuse scores only for the same query and ordered excerpts, evicting old entries and retrying failures", async () => {
  let calls=0;
  const score=cachedScorer(async (_,texts)=>{
    calls++;
    if (calls===1) throw new Error("offline");
    return texts.map(()=>calls);
  },2);
  await assert.rejects(score("A",["X","Y"]));
  assert.deepEqual(await score("A",["X","Y"]),[2,2]);
  assert.deepEqual(await score("A",["X","Y"]),[2,2]);
  assert.deepEqual(await score("A",["Y","X"]),[3,3]);
  assert.deepEqual(await score("B",["X","Y"]),[4,4]);
  assert.deepEqual(await score("A",["X","Y"]),[5,5]);
  assert.deepEqual(await score("A",["X","Z"]),[6,6]);
});

test("reranking respects speaker intent, bounds excerpts and keeps original records", async () => {
  const rows = ["user","assistant","tony"].map((speaker,i)=>({speaker,quote:"z".repeat(750)+i}));
  const tied = async (_,texts)=>{
    assert.ok(texts.every(t=>t.length===700));
    return texts.map(()=>0);
  };
  const personal = await rerankArchive(rows,"my topic","personal",tied);
  assert.equal(personal[0],rows[0]);
  assert.equal(personal[1],rows[2]);
  const advice = await rerankArchive(rows,"your advice","assistant",tied);
  assert.equal(advice[1],rows[1]);
  assert.equal(advice[1].quote.length,751);
  assert.deepEqual(await rerankArchive(rows.slice(0,2),"x","neutral",()=>assert.fail()),rows.slice(0,2));
});

test("deeper personal pages promote event accounts without changing the first ten hits or scoring more passages", async ()=>{
  const rows = Array.from({length:44},(_,i)=>({quote:"Potential activity "+i,speaker:"assistant"}));
  rows[31] = {quote:"I bought a ticket yesterday",speaker:"tony"};
  rows[40] = {quote:"I ran last week",speaker:"user"};
  const scores = async (_,texts)=>{
    assert.deepEqual(texts,rows.slice(0,20).map(r=>r.quote));
    return texts.map(()=>0);
  };
  const result = await rerankArchive(rows,"How many tickets did I buy?","personal",scores);
  assert.deepEqual(result.slice(0,10),rows.slice(0,10));
  assert.ok(result.indexOf(rows[31])<20);
  assert.deepEqual(result.slice(40),rows.slice(40));
  assert.deepEqual(new Set(result),new Set(rows));
  assert.deepEqual(await rerankArchive(rows,"Which did you suggest first?","assistant",scores),rows);
  assert.deepEqual(await rerankArchive(rows,"What happened first?","neutral",scores),rows);
});

test("counts and timelines use vector similarity and user reports after the first hit", async ()=>{
  const rows = [
    {speaker:"user",quote:"The order"},
    {speaker:"user",quote:"Arrival times",distance:null},
    {speaker:"tony",quote:"I went yesterday",distance:0.55},
    {speaker:"user",quote:"Morning delivery",distance:0.40},
    {speaker:"user",quote:"Parking",distance:0.9},
  ];
  const tied = async (_,texts)=>texts.map(()=>0);
  for (const query of ["How many deliveries did I get?","Which arrived first?"]) {
    const ranked = await rerankArchive(rows,query,"personal",tied);
    assert.deepEqual(ranked,[rows[0],rows[3],rows[2],rows[1],rows[4]]);
  }
  assert.deepEqual(await rerankArchive(rows,"Where did I park?","personal",tied),rows);
  assert.deepEqual(await rerankArchive(rows,"What did you suggest first?","assistant",tied),rows);
});

test("shared discussions keep both speakers eligible without treating a prior chat as a personal event", async ()=>{
  const {episodeParams}=await import("../scripts/lib/episode-search.mjs");
  const {eventQuestion}=await import("../scripts/lib/archive-rerank.mjs");
  const intent=q=>episodeParams([],q)[2];
  for (const q of [
    "Can you remind me how many routes we discussed last time?",
    "In our previous chat, which restaurant had a terrace?",
    "What was the bike shop we talked about?",
    "Could you remind me of the name of that museum?",
  ]) {
    assert.equal(intent(q),"discussion");
    assert.equal(eventQuestion(q,intent(q)),false);
  }
  for (const q of [
    "In our last chat, what did I say about the museum?",
    "Which hotel did I reserve in our previous conversation?",
    "Remind me of the name of my first pet.",
    "What was my plan when we discussed the move?",
    "Can you remind me when I paid the bill?",
    "What did we agree on in our last chat?",
    "Which name was the one we ultimately chose in our previous conversation?",
    "In our previous discussion, can you remind me what we decided to call the project?",
    "We talked about the holiday. What was the date I booked?",
    "Can you remind me of the name of the school I attended?",
  ]) assert.equal(intent(q),"personal");
  assert.equal(intent("In our last conversation, which route did you suggest?"),"assistant");
  assert.equal(intent("When was the first launch?"),"neutral");
});

test("a single citation carries less speaker and event weight when ranking whole conversations", async ()=>{
  const first={speaker:"user",quote:"Original first result"};
  const reply={speaker:"assistant",quote:"The dates were confirmed."};
  const note={speaker:"tony",quote:"I went yesterday.",distance:0.45};
  const rows=[first,reply,note];
  const order=(q,lead,perEpisode)=>rerankArchive(rows,q,"personal",async()=>[-100,lead,0],perEpisode);
  assert.deepEqual(await order("What was my itinerary?",2,1),rows);
  assert.deepEqual(await order("What was my itinerary?",2,5),[first,note,reply]);
  assert.deepEqual(await order("When was my trip?",6,1),rows);
  assert.deepEqual(await order("When was my trip?",6,2),[first,note,reply]);
  assert.deepEqual(await order("When was my trip?",0,1),[first,note,reply]);
});

test("opening scores stay within the citation window and fail closed on malformed output",async()=>{
  const rows=Array.from({length:41},(_,i)=>({quote:"Reply "+i,opening:"Topic "+i,speaker:"assistant"}));
  const calls=[];
  const score=async(_,texts)=>{
    calls.push(texts);
    return texts.map(()=>0);
  };
  const query="When did I travel?";
  await rerankArchive(rows,query,"personal",score);
  assert.deepEqual(calls,[rows.slice(0,20).map(r=>r.quote),rows.slice(0,20).map(r=>r.opening)]);
  for (const intent of ["assistant","discussion"]) {
    calls.length=0;
    await rerankArchive(rows,query,intent,score);
    assert.equal(calls.length,1);
  }
  for (const invalid of [[],Array(20).fill(NaN)]) {
    await assert.rejects(rerankArchive(rows,query,"personal",async(_,texts)=>
      texts[0]==="Topic 0" ? invalid : texts.map(()=>0)),/Invalid ranking scores/);
  }
});

test("wide personal events reserve the first fifteen and score five more by topic within forty", async()=>{
  const rows=Array.from({length:45},(_,i)=>({quote:"Reply "+i,opening:"Topic "+i,
    speaker:"assistant",opening_similarity:i>=35?0.9:0.5}));
  const calls=[];
  const score=async(_,texts)=>{
    calls.push(texts);
    return texts.map(()=>0);
  };
  const input="When did I buy the tickets?";
  const ranked=await rerankArchive(rows,input,"personal",score);
  const selected=[...rows.slice(0,15),...rows.slice(35,40)];
  assert.deepEqual(calls,[selected.map(r=>r.quote),selected.map(r=>r.opening)]);
  assert.equal(ranked[0],rows[0]);
  assert.deepEqual(ranked.slice(1,6),rows.slice(35,40));
  assert.deepEqual(ranked.slice(40),rows.slice(40));
  assert.equal(new Set(ranked).size,45);
  assert.deepEqual(new Set(ranked),new Set(rows));
  calls.length=0;
  await rerankArchive(rows,"How many tickets were left?","neutral",score);
  assert.deepEqual(calls[0],rows.slice(0,20).map(r=>r.quote));
});

test("a first-person opening can break a close tie only for personal events",async()=>{
  const rows=["Topic","Several journeys","I went by train"].map(opening=>({quote:"Details",speaker:"assistant",opening}));
  const score=async(_,texts)=>texts.map(()=>0);
  assert.deepEqual(await rerankArchive(rows,"When did I travel?","personal",score),[rows[0],rows[2],rows[1]]);
  assert.deepEqual(await rerankArchive(rows,"When was the trip?","neutral",score),rows);
  assert.deepEqual(await rerankArchive(rows,"Where did I travel?","personal",score),rows);
  assert.deepEqual(await rerankArchive(rows,"When did I travel?","personal",score,5),rows);
});

test("personal questions about events ago prefer recent action reports below the first five",async()=>{
  const rows=Array.from({length:22},(_,i)=>({quote:"Reply "+i,opening:"I just want advice",speaker:"assistant"}));
  rows[5].quote="I just bought a bike";
  rows[6].opening="My friend just bought a bike";
  rows[7].opening="I just need help";
  rows[11].opening="We just finished the ride";
  rows[14].opening="I've just bought a bike";
  rows[20].opening="I just went shopping";
  const tied=async(_,texts)=>texts.map(()=>0);
  const question="What did I buy two weeks ago?";
  const ranked=await rerankArchive(rows,question,"personal",tied);
  assert.deepEqual(ranked.slice(0,5),rows.slice(0,5));
  assert.deepEqual(ranked.slice(5,10),[rows[11],rows[14],...rows.slice(5,8)]);
  assert.deepEqual(new Set(ranked),new Set(rows));
  for (const [query,intent,count] of [
    [question,"personal",2],[question,"assistant",1],[question,"neutral",1],
    ["When did I buy the bike?","personal",1],
  ]) {
    assert.deepEqual(await rerankArchive(rows,query,intent,tied,count),rows);
  }
});

test("personal counts favor related conversations inside the existing top ten",async()=>{
  const rows=Array.from({length:12},(_,i)=>({
    speaker:i<8?"user":"assistant", quote:i<8?"I went yesterday "+i:"Reply "+i,
    opening:"Subject "+i, opening_similarity:i<8?0.5:0.58,
  }));
  const query="How many doctors did I visit?";
  const tied=async(_,texts)=>texts.map(()=>0);
  const timeline=await rerankArchive(rows,"When did I visit?","personal",tied);
  assert.deepEqual(timeline,rows);
  for (const question of [query,"What was my total number of visits?"]) {
    const ranked=await rerankArchive(rows,question,"personal",tied);
    assert.deepEqual(ranked,[...rows.slice(0,3),rows[8],rows[9],...rows.slice(3,8),...rows.slice(10)]);
  }
  for (const [question,intent,cap] of [
    ["How many days ago did I visit?","personal",1],[query,"personal",2],[query,"neutral",1],
  ]) {
    assert.deepEqual(await rerankArchive(rows,question,intent,tied,cap),
      await rerankArchive(rows,"When did I visit?",intent,tied,cap));
  }
  const missing=rows.map(row=>({...row,opening_similarity:null})).reverse();
  assert.deepEqual(await rerankArchive(missing,query,"personal",tied),
    await rerankArchive(missing,"When did I visit?","personal",tied));
});

test("relative dates favor same-day action reports within the first ten conversations",async()=>{
  const rows=Array.from({length:12},(_,i)=>({
    quote:"Reply "+i,opening:"I need advice",speaker:"assistant",
  }));
  rows[4].opening="I need advice today";
  rows[5].opening="I just bought tickets";
  rows[6].opening="We just finished the hike today";
  rows[7].opening="I've just bought tickets this morning";
  rows[8].opening="I just need advice today";
  rows[9].opening="My friend just bought tickets today";
  rows[10].opening="I just met a friend";
  const tied=async(_,texts)=>texts.map(()=>0);
  const query="What did I do two weeks ago?";
  const ranked=await rerankArchive(rows,query,"personal",tied);
  // The first pass already promotes recent actions within the lower ranks.
  assert.deepEqual(ranked,[...rows.slice(0,3),rows[6],rows[7],rows[3],rows[4],
    rows[5],rows[10],rows[8],rows[9],rows[11]]);
  for (const [question,intent,cap] of [
    ["When did I go hiking?","personal",1],[query,"neutral",1],[query,"personal",2],
  ]) {
    assert.deepEqual(await rerankArchive(rows,question,intent,tied,cap),rows);
  }
});

test("message counts can surface user openings without dropping a top-five conversation",async()=>{
  const rows=Array.from({length:12},(_,i)=>({
    speaker:"user",quote:"Details "+i,episode_id:"episode-"+i,is_opening:false,
  }));
  rows[3].quote="I went yesterday";
  rows[4].quote="I just returned";
  rows[3].episode_id=rows[0].episode_id;
  rows[4].episode_id=rows[1].episode_id;
  rows[6].is_opening=true;
  rows[7].is_opening=true;
  rows[7].speaker="tony";
  rows[10].is_opening=true;
  const query="How many trips did I make?";
  const score=async(_,texts)=>texts.map(t=>t.startsWith("I ") ? -3 : 0);
  const rank=(input,question=query,intent="personal",cap=5)=>rerankArchive(input,question,intent,score,cap);
  const expected=[...rows.slice(0,3),rows[6],rows[7],...rows.slice(3,6),...rows.slice(8)];
  assert.deepEqual(await rank(rows),expected);
  assert.deepEqual(await rank(rows,"What was the total number of trips?","neutral"),expected);
  assert.deepEqual(await rank(rows,"When did I travel?"),rows);
  assert.deepEqual(await rank(rows,query,"personal",1),await rank(rows,"When did I travel?","personal",1));
  const unique=rows.map((row,i)=>({...row,episode_id:String(i)}));
  assert.deepEqual(await rank(unique),unique);
  const missing=rows.map(row=>({...row,is_opening:false}));
  assert.deepEqual(await rank(missing),missing);
  const replies=rows.map(row=>({...row,speaker:row.is_opening?"assistant":"user"}));
  assert.deepEqual(await rank(replies),await rank(replies,"When did I travel?"));
});

test("event comparisons can surface durations without losing a top-five conversation",async()=>{
  const rows=Array.from({length:12},(_,i)=>({
    speaker:i===7?"tony":"user",quote:"Details "+i,episode_id:"episode-"+i,
  }));
  rows[3].episode_id=rows[0].episode_id;
  rows[4].episode_id=rows[1].episode_id;
  rows[5].quote="I ran 5 miles";
  rows[6].quote="The repair took three weeks";
  rows[7].quote="The car was gone for 12 days";
  rows[8].quote="It was a month";
  rows[10].quote="Wait two hours";
  const query="Which happened first, the repair or the drive?";
  const tied=async(_,texts)=>texts.map(()=>0);
  const rank=(input,question=query,intent="neutral",cap=5)=>rerankArchive(input,question,intent,tied,cap);
  const expected=[...rows.slice(0,3),rows[6],rows[7],...rows.slice(3,6),...rows.slice(8)];
  assert.deepEqual(await rank(rows),expected);
  assert.deepEqual(await rank(rows,"Did I travel before or after the repair?","personal",12),expected);
  assert.deepEqual(await rank(rows,"Which event happened first?"),rows);
  assert.deepEqual(await rank(rows,"Was the repair quick or slow?"),rows);
  assert.deepEqual(await rank(rows,query,"neutral",1),rows);
  assert.deepEqual(await rank(rows,query,"assistant"),rows);
  assert.deepEqual(await rank(rows,query,"discussion"),rows);
  assert.deepEqual(await rank(rows.map((r,i)=>({...r,episode_id:String(i)}))),
    rows.map((r,i)=>({...r,episode_id:String(i)})));
  const replies=rows.map(r=>({...r,speaker:"assistant"}));
  assert.deepEqual(await rank(replies),replies);
  const late=rows.map(r=>({...r,quote:"x".repeat(700)+" "+r.quote}));
  assert.deepEqual(await rank(late),late);
});

test("personal suggestions can use a verified preference anywhere in forty eligible messages",async()=>{
  const rows=Array.from({length:42},(_,i)=>({
    speaker:"tony",kind:"codex_session",quote:"Detail "+i,episode_id:"episode-"+i,
  }));
  rows[5]={...rows[5],quote:"I prefer hardcover",kind:"unknown"};
  rows[6]={...rows[6],quote:"I prefer puzzles",kind:"unknown",speaker:"user",message:{role:"assistant"}};
  rows[7].quote="I like the idea";
  rows[8].quote="x".repeat(700)+" I prefer science";
  rows[24]={...rows[24],speaker:"user",message:{role:"user"},quote:"I enjoy short podcasts"};
  rows[39].quote="I work in a recording studio";
  rows[40].quote="I prefer morning shows";
  const query="Can you suggest podcasts for my commute?";
  const score=async(_,texts)=>{
    assert.equal(texts.length,20);
    return texts.map(()=>0);
  };
  const rank=(question=query,intent="personal",cap=5)=>rerankArchive(rows,question,intent,score,cap);
  const selected=new Set([rows[24],rows[39]]);
  const expected=[...rows.slice(0,3),...selected,...rows.slice(3).filter(r=>!selected.has(r))];
  assert.deepEqual(await rank(),expected);
  assert.deepEqual(await rank("Could you recommend a show for me?","personal",12),expected);
  assert.deepEqual(await rank("What podcasts did I mention?"),rows);
  assert.deepEqual(await rank(query,"personal",1),rows);
  assert.deepEqual(await rank(query,"neutral"),rows);
  assert.deepEqual(await rank(query,"discussion"),rows);
});

test("short recommendation lists use the earliest remaining citation when only one preference qualifies",async()=>{
  const rows=Array.from({length:7},(_,i)=>({
    speaker:"user",message:{role:"user"},quote:i===6 ? "I prefer short hikes" : "Hikes "+i,
  }));
  const ranked=await rerankArchive(rows,"Would you recommend hikes for me?","personal",async(_,texts)=>texts.map(()=>0),2);
  assert.deepEqual(ranked,[...rows.slice(0,4),rows[6],...rows.slice(4,6)]);
});

test("personal counts can trade a duplicate for an opening aside with an event clue",async()=>{
  const rows=Array.from({length:12},(_,i)=>({
    episode_id:i===3 ? 2 : i,quote:"Can you help me plan?",speaker:"user",message:{role:"user"},
  }));
  rows[5].quote="By the way, I bought boots";
  rows[6]={...rows[6],is_opening:true,quote:"By the way, I need help"};
  rows[7]={...rows[7],is_opening:true,quote:"Speaking of shoes, we bought boots",message:{role:"assistant"}};
  rows[8]={...rows[8],is_opening:true,episode_id:0,quote:"Incidentally, I got sandals"};
  rows[9]={...rows[9],is_opening:true,quote:"Speaking of shoes, I bought sandals"};
  rows[10]={...rows[10],is_opening:true,quote:"By the way, we bought sneakers"};
  const score=async(_,texts)=>texts.map((_,i)=>-12*i);
  const rank=(list,query="How many shoes did I buy?",intent="personal",cap=5)=>rerankArchive(list,query,intent,score,cap);
  const expected=[...rows.slice(0,3),rows[4],rows[9],rows[3],...rows.slice(5,9),...rows.slice(10)];
  assert.deepEqual(await rank(rows),expected);
  assert.deepEqual(await rank(rows,"What was my total?","personal",12),expected);
  for (const change of [{episode_id:3},{quote:"It was 7 pairs"},{quote:"We recently bought a pair"},{quote:"I've already paid"}]) {
    const protectedRows=rows.with(3,{...rows[3],...change});
    assert.deepEqual(await rank(protectedRows),protectedRows);
  }
  for (const change of [{quote:"x".repeat(700)+" By the way, yesterday"},{message:null},{is_opening:false}]) {
    const skipped=rows.with(9,{...rows[9],...change});
    assert.deepEqual(await rank(skipped),skipped);
  }
  assert.deepEqual(await rank(rows,"How many shoes?", "neutral"),rows);
  assert.deepEqual(await rank(rows,"When did I buy my shoes?"),rows);
  assert.deepEqual(await rank(rows,"How many shoes did I buy?","personal",1),rows);
});

test("count asides add at most one citation from each new conversation",async()=>{
  const rows=[0,1,2,0,1,5,5,7].map((episode_id,i)=>({
    episode_id,kind:"codex_session",speaker:"tony",is_opening:i>=5,
    quote:i<5 ? "Another follow-up" : "By the way, I have 3 pairs",
  }));
  const ranked=await rerankArchive(rows,"How many pairs do I have?","personal",async(_,texts)=>texts.map((_,i)=>-12*i),5);
  assert.deepEqual(ranked,[0,1,2,5,7,3,4,6].map(i=>rows[i]));
});

test("personal age questions can use explicit ages from fifty eligible citations",async()=>{
  const rows=Array.from({length:52},(_,i)=>({
    episode_id:i,quote:"An unrelated note",speaker:"user",message:{role:"user"},
  }));
  rows[5].quote="I was 17 minutes late";
  rows[6]={...rows[6],quote:"I turned 32",message:null};
  rows[7]={...rows[7],quote:"I turned 25",message:{role:"assistant"}};
  rows[8].quote="x".repeat(700)+" at age 26";
  rows[41].quote="I just turned 32.";
  rows[43]={...rows[43],episode_id:41,quote:"At age 27"};
  rows[49].quote="I was a 22-year-old student.";
  rows[50].quote="I graduated at the age of 21.";
  const score=async(_,texts)=>{assert.equal(texts.length,20);return texts.map((_,i)=>-12*i);};
  const query="How old was I when I moved?";
  const run=(q=query,intent="personal",cap=12)=>rerankArchive(rows,q,intent,score,cap);
  const expected=rows.with(4,rows[41]).with(41,rows[4]).with(3,rows[49]).with(49,rows[3]);
  assert.deepEqual(await run(),expected);
  assert.deepEqual(await run("How much older am I now?", "personal",5),expected);
  assert.deepEqual(await run("How old is my car?"),rows);
  assert.deepEqual(await run(query,"discussion"),rows);
  assert.deepEqual(await run(query,"personal",1),rows);
  rows[49].quote="I was 19 minutes early";
  assert.deepEqual(await run(),rows.with(4,rows[41]).with(41,rows[4]));
  rows[4].quote="I graduated at age 20";
  assert.deepEqual(await run(),rows.with(3,rows[41]).with(41,rows[3]));
});

test("spending comparisons swap within a conversation and keep its opening and priced messages",async()=>{
  const rows=Array.from({length:51},(_,i)=>({
    episode_id:i,quote:"A follow up",speaker:"tony",kind:"codex_session",is_opening:false,
  }));
  rows[2].quote="The original cost was 14 euros";
  rows[3].is_opening=true;
  for (const [i,id] of [[5,0],[6,1],[7,2],[8,3],[9,4],[10,12],[48,1],[49,4],[50,4]]) {
    rows[i]={...rows[i],episode_id:id,quote:"I paid $40.",is_opening:i>9};
  }
  rows[49].speaker="assistant";
  const score=async(_,texts)=>texts.map((_,i)=>-12*i);
  const run=(q,cap=12)=>rerankArchive(rows,q,"personal",score,cap);
  const query="How much more did I pay for my ticket?";
  const expected=rows.with(1,rows[48]).with(48,rows[1]).with(4,rows[9]).with(9,rows[4]);
  assert.deepEqual(await run(query),expected);
  assert.deepEqual(await run("Which shop did I spend the most money at?",5),expected);
  assert.deepEqual(await run("How much did I pay?"),rows);
  assert.deepEqual(await run("How much money did I pay on my most recent visit?"),rows);
  assert.deepEqual(await run("How much more time did I spend waiting?"),rows);
  assert.deepEqual(await run(query,1),rows);
});

test("concurrent scoring shares only identical ordered inputs within the same scorer",async()=>{
  const {promise,resolve}=Promise.withResolvers();
  let calls=0;
  const model=async(_,texts)=>{
    const id=++calls;
    await promise;
    return texts.map(()=>id);
  };
  const a=cachedScorer(model),b=cachedScorer(model);
  const responses=Promise.all([
    a("q",["x","y"]),a("q",["x","y"]),a("q",["y","x"]),
    a("Q",["x","y"]),a("q",["x","changed"]),b("q",["x","y"]),
  ]);
  resolve();
  assert.deepEqual(await responses,[[1,1],[1,1],[2,2],[3,3],[4,4],[5,5]]);
  assert.deepEqual(await a("q",["x","y"]),[1,1]);
  assert.equal(calls,5);
});

test("shared failed or invalid inference does not poison subsequent attempts",async()=>{
  for (const invalid of [true,false]) {
    let calls=0;
    const score=cachedScorer(async()=>{
      if (++calls>1) return [7];
      if (invalid) return [NaN];
      throw new Error("offline");
    });
    const attempts=await Promise.allSettled([score("q",["x"]),score("q",["x"])]);
    assert.ok(attempts.every(r=>r.status==="rejected"));
    assert.equal(calls,1);
    assert.deepEqual(await score("q",["x"]),[7]);
    assert.equal(calls,2);
  }
});

test("reranked brief pages score only ten visible excerpts and widen for close or broad questions",async()=>{
  const {rerankBrief}=await import("../scripts/lib/archive-rerank.mjs");
  const rows=Array.from({length:12},(_,id)=>({id,gap:0,quote:String(id).repeat(600),
    speaker:"user",source_locator:"tbrain:session",message:{speaker:id===3?"Lin":"Pat"}}));
  const run=(query,logits,count=7,input=rows)=>rerankBrief(
    {rows:input,firstPageSize:count},query,async(q,texts)=>{
      assert.equal(q,query);
      assert.deepEqual(texts,rows.slice(0,10).map(r=>r.quote.slice(0,500)));
      return logits;
    });
  const scores=[4,0,0,4,0,0,0,0,0,0];
  const question="What did Lin choose?";
  const page=await run(question,scores);
  assert.deepEqual(page.rows.map(r=>r.id),[3,0,1,2,4,5,6,7,8,9,10,11]);
  assert.equal(page.firstPageSize,2);
  assert.equal((await run(question,scores.with(0,4.5))).firstPageSize,2);
  assert.equal((await run(question,scores.with(0,4.51))).firstPageSize,7);
  assert.equal((await run("Which books did Lin choose?",scores)).firstPageSize,7);
  assert.equal((await run("What did Lin choose?",scores.with(0,5),1)).firstPageSize,3);
  for (const query of ["What did Lina choose?","What did the user choose?","What did I prefer?"]) {
    const fallback={rows,firstPageSize:1};
    assert.equal(await rerankBrief(fallback,query,()=>assert.fail()),fallback);
  }
  assert.equal((await run("What did the user choose?",scores)).rows[0].id,0);
  await assert.rejects(run(question,scores.slice(1)));
  await assert.rejects(run(question,scores.with(0,NaN)));
  for (const input of [[],rows.slice(0,1),rows.map(r=>({...r,gap:1}))]) {
    const fallback={rows:input,firstPageSize:null};
    assert.deepEqual(await rerankBrief(fallback,question,()=>assert.fail()),fallback);
  }
});

test("brief reranking favors near ties from the leading named speaker in the same episode",async()=>{
  const {rerankBrief}=await import("../scripts/lib/archive-rerank.mjs");
  const rows=["Lin","Pat","Lin","Lin","Lin","Pat"].map((name,id)=>({
    id,quote:"example",episode_id:id===2?"other":"one",gap:0,
    speaker:"user",source_locator:"tbrain:one",message:{speaker:name},
  }));
  const read=async(query,values,input=rows)=>{
    const page=await rerankBrief({rows:input,firstPageSize:4},query,async()=>values);
    return [page.firstPageSize,page.rows.map(h=>h.id)];
  };
  // A companion can pass a similar result without changing the original
  // lead, its margin or the order of ties between other candidates.
  const scores=[6,7.9,5.8,5.5,4.6,4];
  assert.deepEqual(await read("What did Lin choose?",scores),[4,[0,1,3,2,4,5]]);
  // Two turns in the same episode must not crowd out a close second hit.
  assert.deepEqual(await read("What did Lin choose?",scores.with(4,5.4)),[4,[0,1,3,4,2,5]]);
  assert.deepEqual(await read("Which books did Lin choose?",scores),[4,[0,1,2,3,4,5]]);
  assert.deepEqual(await read("What did Lin choose?",[6,6.5,4,4.25,2,0]),[2,[0,3,1,2,4,5]]);
  const missing=rows.map(row=>({...row,episode_id:null}));
  assert.deepEqual(await read("What did Lin choose?",scores,missing),[4,[0,1,2,3,4,5]]);
  assert.deepEqual(await read("What did Lin choose?",[5,8,4.8,4.5,3.6,4]),[4,[1,0,2,3,4,5]]);
});

test("brief pages defer only a weak suffix and retain broad or same-speaker evidence",async()=>{
  const {rerankBrief}=await import("../scripts/lib/archive-rerank.mjs");
  const rows=Array.from({length:7},(_,id)=>({id,quote:"sample",episode_id:id,gap:0,speaker:"Lin"}));
  rows[0].episode_id="first";
  const run=(query,values,input=rows)=>rerankBrief({rows:input,firstPageSize:6},query,async()=>values);
  const scores=[6,5,0,-1,-4,-5,-7];
  const query="What did Lin choose?";
  const narrow=await run(query,scores);
  assert.equal(narrow.firstPageSize,3);
  assert.deepEqual(narrow.rows,rows);
  assert.equal((await run(query,scores.with(3,1).with(2,1))).firstPageSize,4);
  assert.equal((await run("Which books did Lin choose?",scores)).firstPageSize,5);
  const companion=rows.with(5,{...rows[5],episode_id:"first"});
  assert.equal((await run(query,scores,companion)).firstPageSize,6);
  assert.equal((await run(query,scores.slice(0,2),rows.slice(0,2))).firstPageSize,null);
});

test("wide brief scoring protects both leaders, checks both batches and only promotes eligible turns",async()=>{
  const {rerankBrief}=await import("../scripts/lib/archive-rerank.mjs");
  const rows=Array.from({length:23},(_,id)=>({id,quote:String(id).padEnd(700,"x"),
    speaker:"user",source_locator:"tbrain:one",message:{speaker:id===13?"Pat":"Lin"},
    episode_id:[12,13].includes(id)?0:id,gap:0}));
  rows[0].episode_id=rows[12].episode_id=rows[13].episode_id="same";
  const run=async(input=rows,bad=false)=>{
    const batches=[];
    const page=await rerankBrief({rows:input,firstPageSize:6},"What did Lin say?",async(_,texts)=>{
      batches.push(texts.map(t=>parseInt(t,10)));
      assert.ok(texts.every(t=>t.length===500));
      if (bad && batches.length===2) return [NaN];
      return texts.map(t=>[8,7,6,5,4,3,2,1,0,-1,10,8,7,9][parseInt(t,10)]??-5);
    },{wide:true});
    return [page,batches];
  };
  const [page,batches]=await run();
  assert.deepEqual(batches,[rows.slice(0,10),rows.slice(10,20)].map(g=>g.map(h=>h.id)));
  assert.deepEqual(page.rows.slice(0,5).map(h=>h.id),[0,1,12,10,2]);
  assert.equal(page.firstPageSize,6);
  assert.deepEqual(page.rows.slice(20),rows.slice(20));
  assert.equal(new Set(page.rows).size,rows.length);
  assert.deepEqual((await run(rows.slice(0,13)))[1][1],[10,11,12]);
  await assert.rejects(run(rows,true),/Invalid ranking scores/);
  // A caller asking only for the protected pair can also skip the
  // second batch when the natural first page is longer.
  for (const [offset,limit] of [[0,1],[0,2],[1,1],[1,2]]) {
    let calls=0;
    const result=await rerankBrief({rows,firstPageSize:6},"What did Lin say?",async(_,texts)=>{
      calls++;
      return texts.map(()=>0);
    },{wide:true,offset,limit});
    assert.equal(calls,offset+limit<=2?1:2);
    assert.equal(!!result.partial,offset+limit<=2);
    assert.equal(result.firstPageSize,6);
  }
  for (const input of [rows.map(r=>({...r,gap:1})),rows.map(r=>r.id<10?{...r,message:null}:r)]) {
    const [plain,calls]=await run(input);
    assert.deepEqual(calls,[]);
    assert.deepEqual(plain.rows,input);
  }
});

test("wide continuations favor nearby evidence only beyond the natural page",async()=>{
  const {rerankBrief}=await import("../scripts/lib/archive-rerank.mjs");
  const rows=Array.from({length:13},(_,id)=>({id,quote:String(id),speaker:"user",
    source_locator:"tbrain:one",message:{speaker:"Lin"},gap:0,episode_id:"same",
    start_offset:2000+100*id,end_offset:2010+100*id}));
  Object.assign(rows[0],{start_offset:500,end_offset:510});
  Object.assign(rows[10],{start_offset:810,end_offset:820});
  Object.assign(rows[11],{start_offset:511,end_offset:521,episode_id:"other"});
  Object.assign(rows[12],{start_offset:189,end_offset:199});
  const run=async(input,offset,limit)=>rerankBrief({rows:input,firstPageSize:3},"What did Lin say?",
    async(_,texts)=>texts.map(t=>[9,8,7,6,5,4,3,2,1,0,6,10,7,12][Number(t)]),{wide:true,offset,limit});
  const page=await run(rows,0,10);
  assert.equal(page.firstPageSize,3);
  assert.deepEqual(page.rows.slice(0,6).map(r=>r.id),[0,1,2,10,3,4]);
  assert.deepEqual((await run(rows,3,2)).rows,page.rows);
  const earlier=rows.with(10,{...rows[10],start_offset:190,end_offset:200});
  assert.equal((await run(earlier,3,10)).rows[3].id,10);
  const reply=rows.with(10,{...rows[10],quote:"13",message:{speaker:"Pat"}});
  assert.equal((await run(reply,3,10)).rows[3].id,10);
  const missing=rows.with(10,{...rows[10],start_offset:null,end_offset:null});
  assert.equal((await run(missing,3,10)).rows[3].id,3);
});

test("a decisive named hit can stand alone without changing the protected pair or later order",async()=>{
  const {rerankBrief}=await import("../scripts/lib/archive-rerank.mjs");
  const rows=Array.from({length:20},(_,id)=>({id,quote:String(id),speaker:"Lin",episode_id:"e"+id,gap:0}));
  const read=async({query="What did Lin build?",input=rows,lead=5,next=-1,wide=true,offset=0}={})=>{
    const batches=[];
    const page=await rerankBrief({rows:input,firstPageSize:5},query,async(_,texts)=>{
      batches.push(texts);
      return texts.map(t=>Number(t)===0?lead:Number(t)===1?next:Number(t)===10?12:-9);
    },{wide,offset,limit:10});
    return {...page,batches:batches.length};
  };
  const page=await read();
  assert.equal(page.firstPageSize,1);
  assert.equal(page.batches,1);
  assert.equal(page.partial,true);
  assert.equal((await read({wide:false})).firstPageSize,1);
  const rest=await read({offset:1});
  assert.equal(rest.batches,2);
  assert.equal(rest.firstPageSize,1);
  assert.deepEqual(rest.rows.slice(0,3),[rows[0],rows[1],rows[10]]);
  assert.deepEqual(rest.rows,(await read({offset:2})).rows);
  const other=rows.with(1,{...rows[1],speaker:"Pat"});
  assert.equal((await read({input:other,lead:2,next:2})).firstPageSize,1);
  for (const word of ["When","Where"]) {
    assert.equal((await read({query:word+" did Lin build it?",next:3.5})).firstPageSize,1);
  }
  for (const options of [
    {lead:4.99},{next:-0.99},{query:"When did Lin build it?",lead:4.99,next:3},
    {input:rows.with(1,{...rows[1],episode_id:"e0"})},
    {input:rows.with(1,{...rows[1],episode_id:null})},
    {input:other.with(1,{...other[1],episode_id:"e0"})},
  ]) assert.equal((await read(options)).firstPageSize,2);
  assert.ok((await read({query:"Which houses did Lin build?"})).firstPageSize>=3);
});
