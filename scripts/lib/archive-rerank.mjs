// Opt-in local scoring for a bounded prefix of hybrid search. The model only
// sees eligible excerpts. Never retain input text or tensors across requests.
import { inferenceOptions } from "./inference-options.mjs";
import { createHash } from "node:crypto";
import { BRIEF_DEPTH, broadQuestion, quantityQuestion, speakerMatch } from "./episode-search.mjs";
import { archiveEvidenceRole } from "./evidence-provenance.mjs";
import { LruCache } from "./embeddings.mjs";
import { homedir } from "node:os";
import { join } from "node:path";

export const RERANK_DEPTH = 20;
export const WIDE_BRIEF_DEPTH = 2*BRIEF_DEPTH;
const PRESERVE = 10;
const EXTENDED_DEPTH = 40;
export const QUANTITY_DEPTH = 50;
const pastEvent = /\b(i (just|recently|already|actually|had|got|went|was|bought|took|started|have|\w+ed)|ago|last|recently|yesterday|today)\b/i;

// Exclude "I just need" from the regular past-tense suffix match.
const action = String.raw`(?:(?!need\b)\w+ed|got|went|had|took|saw|bought|did|made|won|ran|read|met|came|gave|ate|found|spent|told|sent|flew|began|paid|sold)`;
const subject = String.raw`\b(?:i|we)(?:['\u2019]ve| have)? `;
const recentAction = new RegExp(subject+"just "+action+"\\b","i");
const actionReport = new RegExp(subject+"(?:(?:just|recently|already|actually) )?"+action+"\\b","i");

export function recommendationQuestion(query,intent,perEpisode) {
  return intent==="personal" && perEpisode>1 && /\b(?:can|could|would) you (?:suggest|recommend)\b/i.test(query);
}

// A short page needs every candidate that could enter it.
export function candidateDepth(intent,offset,limit,extended=false) {
  return intent==="personal" && (extended || offset+limit>PRESERVE) ? EXTENDED_DEPTH : RERANK_DEPTH;
}

const preference = /\bi (?:also )?(?:prefer|enjoy|dislike|hate|avoid|want to avoid|work (?:in|as)|live in)\b/i;
const background = /\bi(?:['\u2019]m| am) (?:particularly interested in|really into|allergic to|a fan of|not a fan of|working (?:in|as))\b/i;

// A prior constraint can matter more than another request for suggestions.
// Reconsider just two slots, retaining the relative order in both groups.
function selectPreferences(rows) {
  const choices=rows.slice(3,EXTENDED_DEPTH);
  const selected=new Set();
  for (const row of choices) {
    const text=row.quote.slice(0,700);
    if ((preference.test(text) || background.test(text)) && archiveEvidenceRole(row)==="user") selected.add(row);
    if (selected.size===2) break;
  }
  if (!selected.size) return rows;
  if (selected.size===1) selected.add(choices.find(row=>!selected.has(row)));
  return [...rows.slice(0,3),...choices.filter(row=>selected.has(row)),
    ...choices.filter(row=>!selected.has(row)),...rows.slice(EXTENDED_DEPTH)];
}

const model = "Xenova/ms-marco-MiniLM-L-6-v2";
const revision = "a09144355adeed5f58c8ed011d209bf8ee5a1fec";
let runtime, idle, active = 0;

export async function loadReranker(workerSetting=process.env.TBRAIN_RERANK_WORKERS) {
  const { AutoTokenizer, AutoModelForSequenceClassification } = await import("@huggingface/transformers");
  const options = { revision, cache_dir:join(homedir(),".fuzzy-brain","models") };
  const tokenizer = await AutoTokenizer.from_pretrained(model,options);
  const network = await AutoModelForSequenceClassification.from_pretrained(model,{
    ...options,dtype:"q8",session_options:inferenceOptions("q8",2),
  });
  // Only use a model already loaded by the pinned Transformers runtime.
  // Missing cache files and worker failures use the same local session.
  let workers=[];
  if (workerSetting) {
    const {createWorkers,workerCount}=await import("./archive-workers.mjs");
    workers=createWorkers(workerCount(workerSetting),
      join(options.cache_dir,model,revision,"onnx","model_quantized.onnx"));
  }
  return {tokenizer,network,workers};
}

async function withReranker(run) {
  clearTimeout(idle);
  active++;
  try {
    runtime ??= loadReranker().catch(error=>{ runtime=undefined; throw error; });
    return await run(await runtime);
  } finally {
    if (--active===0 && runtime) {
      idle = setTimeout(()=>{
        const previous = runtime;
        runtime = undefined;
        previous.then(({network,workers})=>{
          for (const worker of workers) worker.close();
          return network.dispose();
        }).catch(()=>{});
      },300_000);
      idle.unref();
    }
  }
}

// Quantized scores depend on batch membership. Keep the original groups of
// five for reranking. Contextual search pairs the four longest excerpts and
// scores the shorter ones in threes, independent of available workers.
function makeBatches(texts,contextual) {
  const order=texts.map((_,i)=>i);
  if (contextual) order.sort((a,b)=>texts[b].length-texts[a].length);
  const batches=[];
  for (let i=0;i<order.length;) {
    const size=contextual ? (i<4 ? 2 : 3) : 5;
    batches.push(order.slice(i,i+size));
    i+=size;
  }
  return batches;
}

function makeRunner({tokenizer,network},query) {
  const score=async (batch,worker)=>{
    const inputs=tokenizer(batch.map(()=>query),{
      text_pair:batch,padding:true,truncation:true,max_length:192,
    });
    let output;
    try {
      if (worker) {
        const result=await worker(inputs);
        if (Array.isArray(result) && result.length===batch.length && result.every(Number.isFinite)) return result;
      }
      output=await network(inputs);
      return Array.from(output.logits.data);
    } finally {
      for (const tensor of [...Object.values(inputs),...Object.values(output ?? {})]) tensor.dispose?.();
    }
  };
  return async (ids,texts,scores,worker)=>{
    const values=await score(ids.map(i=>texts[i]),worker);
    checkScores(values,ids.length);
    ids.forEach((id,j)=>{ scores[id]=values[j]; });
  };
}

// Wait for sibling cleanup before releasing the model on a failure.
async function finish(pending) {
  for (const result of await Promise.allSettled(pending)) {
    if (result.status==="rejected") throw result.reason;
  }
}

// A full page needs every view. Keep each quantized batch intact, but let
// the next free lane take the largest remaining batch across all views.
export async function scoreViews(model,query,views) {
  // With three workers each full view already fills four lanes.
  if (views.length<2 || model.workers.length!==2) {
    const output=[];
    for (const texts of views) output.push(await scoreBatches(model,query,texts,true));
    return output;
  }
  const output=views.map(()=>[]);
  const jobs=views.flatMap((texts,i)=>makeBatches(texts,true).map(ids=>({
    ids,texts,scores:output[i],cost:ids.length*(query.length+texts[ids[0]].length),
  })));
  jobs.sort((a,b)=>b.cost-a.cost);
  const run=makeRunner(model,query);
  let next=0,failed=false;
  await finish([...model.workers,null].map(async worker=>{
    while (!failed && next<jobs.length) {
      const {ids,texts,scores}=jobs[next++];
      try { await run(ids,texts,scores,worker); }
      catch (error) { failed=true; throw error; }
    }
  }));
  return output;
}

export async function scoreBatches(model,query,texts,contextual=false) {
  const {workers}=model;
  const batches=makeBatches(texts,contextual);
  const run=makeRunner(model,query);
  // Four batches on three sessions used to leave one batch waiting for
  // all the others. Start the two largest on workers and let the main
  // session run the two smaller ones back to back. For four sessions
  // start the heaviest full contextual batch first to hide setup time.
  const split=workers.length===2 && batches.length===4;
  if (split || (workers.length===3 && contextual && texts.length===CONTEXT_DEPTH)) {
    // Tokenization pads each batch to its longest pair. Estimate cost
    // from character lengths without changing any quantized group.
    const cost=ids=>ids.length*(query.length+Math.max(...ids.map(i=>texts[i].length)));
    batches.sort((a,b)=>cost(b)-cost(a));
  }
  const scores=[];
  const extra=split ? batches.pop() : null;
  const width=workers.length+1;
  for (let i=0;i<batches.length;i+=width) {
    const group=batches.slice(i,i+width);
    const pending=group.map(async(ids,lane)=>{
      const local=lane===group.length-1;
      await run(ids,texts,scores,local ? null : workers[lane]);
      if (local && extra) await run(extra,texts,scores,null);
    });
    await finish(pending);
  }
  return scores;
}

function checkScores(logits,length) {
  if (logits.length!==length || !logits.every(Number.isFinite)) throw new Error("Invalid ranking scores");
}

// Permission checks and attribution run even on a cache hit. Only digests
// and numeric scores survive, never query strings or evidence excerpts.
export function cachedScorer(score,capacity=32,together) {
  const cache = new LruCache(capacity);
  const read=async (query,texts,load=score)=>{
    const key = createHash("sha256").update(JSON.stringify([query,texts])).digest("hex");
    return cache.getOrLoad(key,async()=>{
      const logits=await load(query,texts);
      checkScores(logits,texts.length);
      return logits;
    });
  };
  if (together) read.views=(query,views)=>{
    // getOrLoad invokes loaders in microtasks only for new keys. Defer
    // dispatch one more microtask to gather the misses from this page.
    const missing=[];
    let pending;
    const load=async (_,texts)=>{
      const index=missing.push(texts)-1;
      pending ??= Promise.resolve().then(()=>together(query,missing));
      return (await pending)[index];
    };
    return Promise.all(views.map(texts=>read(query,texts,load)));
  };
  return read;
}

const local = cachedScorer((query,texts)=>withReranker(model=>scoreBatches(model,query,texts)));
// The same texts can have different logits under the two batching rules.
const contextualLocal = cachedScorer(
  (query,texts)=>withReranker(model=>scoreBatches(model,query,texts,true)),32,
  (query,views)=>withReranker(model=>scoreViews(model,query,views)),
);

// Keep the same ten candidates and batch order at every offset. A
// partial embedding index does not support the brief page cutoff.
export async function rerankBrief(page,query,scorePassages=contextualLocal,{wide=false,offset=0,limit=20}={}) {
  const {rows,firstPageSize,gap=rows[0]?.gap}=page;
  if (rows.length<2 || gap!==0) return page;
  const head=rows.slice(0,BRIEF_DEPTH);
  const match=speakerMatch(query);
  // Scoring generic user/assistant exchanges can bury preferences and
  // later corrections. Require a name on an eligible citation.
  const names=head.map(row=>match(row)?.join(" "));
  if (!names.some(Boolean)) return page;
  async function score(batch,labels,penalty) {
    const logits=await scorePassages(query,batch.map(row=>row.quote.slice(0,500)));
    checkScores(logits,batch.length);
    return batch.map((row,i)=>({row,name:labels[i],score:logits[i]+(labels[i]?2:0)-penalty}));
  }
  let ranked=(await score(head,names,0)).sort((a,b)=>b.score-a.score);

  // Decide the lead before promoting any supporting turns. A follow-up
  // should never replace the first hit or make its lead look smaller.
  const first=ranked[0];
  const broad=broadQuestion.test(query);
  const margin=first.score-ranked[1].score;
  const clear=!broad && margin>=1.5;
  let size=clear ? 2 : Math.min(head.length,Math.max(3,firstPageSize??head.length));
  const companion=hit=>first.name && first.row.episode_id &&
    hit.name===first.name && hit.row.episode_id===first.row.episode_id;
  if (first.name && first.row.episode_id) {
    if (!broad) {
      const priority=hit=>hit.score+Number(companion(hit));
      // Keep both plausible leads on ambiguous questions. Otherwise
      // several related turns could push the runner-up off the page.
      const keep=clear ? 1 : 2;
      const rest=ranked.slice(keep).sort((a,b)=>priority(b)-priority(a));
      ranked=[...ranked.slice(0,keep),...rest];
    }
    // Only defer a trailing run. Lists and comparisons can depend on
    // weaker evidence, so allow twice the score difference there.
    const cutoff=first.score-(broad?10:5);
    while (size>3 && ranked[size-1].score<cutoff && !companion(ranked[size-1])) size--;
  }
  // Preserve the ordinary batch, both leading results and the page boundary.
  // Require stronger evidence from the next ten, but let a related turn
  // overcome that penalty. Later offsets must see the same permutation.
  const extend=wide && rows.length>BRIEF_DEPTH;
  // A request ending inside the protected pair cannot see a promotion.
  // Flag the unfinished tail so only the leading pair can be served directly.
  const partial=extend && (offset+limit<=2 || (offset===0 && size===2));
  if (extend && !partial) {
    const extra=rows.slice(BRIEF_DEPTH,WIDE_BRIEF_DEPTH);
    const more=await score(extra,extra.map(row=>match(row)?.join(" ")),3);
    const priority=hit=>hit.score+(companion(hit)?5:0);
    const rest=ranked.slice(2).concat(more).sort((a,b)=>priority(b)-priority(a));
    // Freeze the natural first page, even on a short request. For later
    // hits relax the second batch penalty by one and favor nearby spans
    // on either side of the leader, including replies by another speaker.
    const continuation=hit=>{
      const a=first.row,b=hit.row;
      const distance=Math.max(a.start_offset-b.end_offset,b.start_offset-a.end_offset);
      const nearby=a.episode_id && a.episode_id===b.episode_id &&
        [a.start_offset,a.end_offset,b.start_offset,b.end_offset].every(Number.isSafeInteger) &&
        distance>=0 && distance<=300;
      return priority(hit)+Number(more.includes(hit))+(nearby?4:0);
    };
    ranked=[...ranked.slice(0,2),...rest];
    const tail=ranked.slice(size).map(hit=>({hit,value:continuation(hit)}));
    tail.sort((a,b)=>b.value-a.value);
    ranked.splice(size,tail.length,...tail.map(t=>t.hit));
  }
  // The page boundary used to rank the tail must stay fixed. Only
  // shorten the visible page after ranking, keeping the runner-up at
  // offset one for both deferred and fully scored continuations.
  const second=ranked[1];
  if (clear && first.name && first.row.episode_id && second.row.episode_id &&
      second.row.episode_id!==first.row.episode_id) {
    const direct=/^(when|where)\b/i.test(query);
    if (!second.name || (first.score>=7 && (margin>=6 || direct))) size=1;
  }
  return {rows:[...ranked.map(hit=>hit.row),...rows.slice(ranked.length)],
    firstPageSize:size<head.length ? size : null,...(partial && {partial:true})};
}

// Counts and timelines often need several indirect mentions of one event.
// Explicit questions about a previous reply keep the advice ranking.
export function eventQuestion(query,intent) {
  return intent!=="assistant" && intent!=="discussion" && /\b(how many|total|first|last|when|before|after|order|ago|earlier|later|since)\b/i.test(query);
}

// With one citation per conversation, its speaker and time clues describe
// only a sample of the conversation. Give the original episode rank more
// influence than when individual messages compete for several slots.
const conversationWeights = {speaker:0.5,similarity:6,event:0.5};
const messageWeights = {speaker:2,similarity:12,event:0.75};

function topicBonus(row,weight=12) {
  return Number.isFinite(row.opening_similarity) ? weight*Math.max(0,row.opening_similarity-0.5) : 0;
}

// Keep three five-passage batches intact. Fill the fourth by topic and
// original rank, then restore input order for deterministic batch scoring.
function scoringPositions(rows,personalEvent) {
  const positions=rows.slice(0,RERANK_DEPTH).map((_,i)=>i);
  if (!personalEvent || rows.length<=RERANK_DEPTH) return positions;
  const start=RERANK_DEPTH-5;
  const contenders=rows.slice(start,EXTENDED_DEPTH).map((row,i)=>({
    index:start+i,score:topicBonus(row)-Math.log(start+i+1),
  }));
  contenders.sort((a,b)=>b.score-a.score);
  return [...positions.slice(0,start),...contenders.slice(0,5).map(c=>c.index).sort((a,b)=>a-b)];
}

// Choose four companions for the fixed first hit. Keep the previous
// order within each group and leave positions beyond ten untouched.
function selectFirstFive(ranked,priority) {
  const top=ranked.slice(0,PRESERVE);
  const candidates=top.slice(1).map(entry=>({entry,value:priority(entry)}));
  candidates.sort((a,b)=>b.value-a.value);
  const first=new Set([top[0],...candidates.slice(0,4).map(c=>c.entry)]);
  top.sort((a,b)=>Number(first.has(b))-Number(first.has(a)));
  ranked.splice(0,top.length,...top);
}

// The timing of an event can appear in a follow-up that names a duration.
// A duration is a ranking clue only. It does not establish an event date.
const duration = /\b(?:\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|few|couple of)\s+(?:minutes?|hours?|days?|weeks?|months?|years?)\b/i;
function durationPriority({row}) {
  return Number((row.speaker==="user" || row.speaker==="tony") && duration.test(row.quote.slice(0,700)));
}

// Reconsider only slots four and five. Keep the original order within
// each group and every conversation already represented in the first five.
function selectMessagePair(ranked,priority) {
  const choices=ranked.slice(3,PRESERVE);
  // Evaluate each bounded excerpt at most once, even on ties.
  const preferred=choices.map(entry=>({entry,value:priority(entry)}))
    .sort((a,b)=>b.value-a.value).slice(0,2).map(c=>c.entry);
  const represented=new Set([...ranked.slice(0,3),...preferred].map(entry=>entry.row.episode_id));
  if (choices.slice(0,2).some(entry=>!represented.has(entry.row.episode_id))) return;
  promotePair(ranked,choices,new Set(preferred));
}

function promotePair(ranked,choices,keep) {
  choices.sort((a,b)=>Number(keep.has(b))-Number(keep.has(a)));
  ranked.splice(3,choices.length,...choices);
}

const aside = /\b(?:by the way|speaking of|incidentally|on a (?:related|side) note|which reminds me|reminds me of)\b/i;
const timeClue = /\b(?:today|recently|yesterday|ago|last (?:week|month|year|night)|earlier|just|this (?:week|month|year)|since)\b/i;

// A count may need an event mentioned in passing in another conversation.
// Keep the earliest citation per conversation, numbers and action reports.
// Only a duplicate in slots four or five can yield to a new conversation.
function includeCountAsides(ranked) {
  const seen=new Set();
  const keep=new Set();
  for (const [i,entry] of ranked.slice(0,5).entries()) {
    const {episode_id,quote}=entry.row;
    const text=quote.slice(0,700);
    if (i<3 || episode_id==null || !seen.has(episode_id) || /\d/.test(text) || actionReport.test(text)) keep.add(entry);
    seen.add(episode_id);
  }
  if (keep.size===5) return;
  const choices=ranked.slice(3,PRESERVE);
  for (const entry of choices.slice(2)) {
    const {row}=entry;
    if (!row.is_opening || row.episode_id==null || seen.has(row.episode_id)) continue;
    const text=row.quote.slice(0,700);
    if (!aside.test(text) || !(actionReport.test(text) || timeClue.test(text) || /\d/.test(text))) continue;
    if (archiveEvidenceRole(row)!=="user") continue;
    keep.add(entry);
    seen.add(row.episode_id);
    if (keep.size===5) break;
  }
  for (const entry of choices.slice(0,2)) if (keep.size<5) keep.add(entry);
  promotePair(ranked,choices,keep);
}

const ageClue = /\b(?:i (?:just |recently )?turned|age of|at age) \d{1,3}\b|\b\d{1,3}[ -]years?[ -]old\b/i;
const priceClue = /[$\u00a3\u20ac]\s*\d|\d[\d.,]*\s*(?:dollars?|usd|euros?|gbp|eur)\b/i;

// Swap individual pairs to avoid shifting every intermediate cutoff.
// An age can come from another conversation. For prices, keep the
// conversation in each slot and prefer an opening over a follow-up.
function includeQuantities(rows,kind) {
  const price=kind==="amount";
  const clue=price ? priceClue : ageClue;
  const matches=row=>clue.test(row.quote.slice(0,700));
  const targets=[];
  for (let i=4;i>=(price ? 1 : 3);i--) {
    if (!(price && rows[i].is_opening) && !matches(rows[i])) targets.push(i);
  }
  if (!targets.length) return;
  const candidates=[];
  for (let i=5;i<Math.min(rows.length,QUANTITY_DEPTH);i++) {
    const row=rows[i];
    if (row.episode_id!=null && matches(row) && archiveEvidenceRole(row)==="user") candidates.push(i);
  }
  if (price) candidates.sort((a,b)=>Number(!!rows[b].is_opening)-Number(!!rows[a].is_opening));
  const used=new Set();
  for (const i of candidates) {
    const id=rows[i].episode_id;
    if (used.has(id)) continue;
    const slot=targets.findIndex(j=>!price || rows[j].episode_id===id);
    if (slot<0) continue;
    const [j]=targets.splice(slot,1);
    [rows[i],rows[j]]=[rows[j],rows[i]];
    used.add(id);
    if (!targets.length) break;
  }
}

export async function rerankArchive(rows,query,intent,scorePassages=local,perEpisode=1) {
  if (rows.length<3) return rows;
  const events = eventQuestion(query,intent);
  const personalEvent = events && intent==="personal" && perEpisode===1;
  const positions = scoringPositions(rows,personalEvent);
  const head = positions.map(i=>rows[i]);
  const logits = await scorePassages(query,head.map(r=>r.quote.slice(0,700)));
  checkScores(logits,head.length);
  // Keep the original first hit. Blend question/passage relevance with the
  // original reciprocal rank and a preference for the requested speaker.
  // Score the conversation topic separately so a long opening never
  // displaces the cited message. Preserve batch positions on missing text.
  let openings;
  if (events && head.some(r=>r.opening)) {
    openings = await scorePassages(query,head.map(r=>(r.opening || r.quote).slice(0,700)));
    checkScores(openings,head.length);
  }
  const weights = perEpisode===1 ? conversationWeights : messageWeights;
  const ranked = head.map((row,i)=>{
    if (i===0) return {row,score:Infinity,countScore:Infinity};
    const user = row.speaker==="tony" || row.speaker==="user";
    const preferred = intent==="assistant" ? row.speaker==="assistant" : intent==="personal" && user;
    const speakerBonus = preferred ? weights.speaker : 0;
    let tenseBonus = 0;
    let score = logits[i]/4 - Math.log(positions[i]+1) + speakerBonus;
    if (events) {
      if (openings) score += 0.33*openings[i];
      // Conversations about the same event may use different words.
      score += topicBonus(row);
      if (personalEvent && row.opening && /\b(i|me|my|we|our|mine|us)\b/i.test(row.opening)) score += 1;
      // Reward similarity above the hybrid cutoff. Missing and zero vectors
      // have no usable distance and must never receive a perfect score.
      if (Number.isFinite(row.distance)) score += weights.similarity*Math.max(0,0.55-row.distance);
      if (user && pastEvent.test(row.quote.slice(0,700))) {
        tenseBonus = weights.event;
        score += tenseBonus;
      }
    }
    if (perEpisode>1) {
      // For counts replace the tense cue with an opening preference.
      const userOpening=user && row.is_opening;
      return {row,score,userOpening,countScore:score-tenseBonus+(userOpening ? 1.5 : 0)};
    }
    return {row,score,countScore:score-(speakerBonus+tenseBonus)+topicBonus(row,8)};
  });
  ranked.sort((a,b)=>b.score-a.score);
  // For relative dates, give recent first-person accounts a second
  // chance below the first five. The report need not date the event.
  if (personalEvent && openings && /\bago\b/i.test(query) && ranked.length>5) {
    const rest = ranked.splice(5);
    for (const entry of rest) {
      if (entry.row.opening && recentAction.test(entry.row.opening)) entry.score += 1.5;
    }
    ranked.push(...rest.sort((a,b)=>b.score-a.score));
    // A user describing what they just did today may be reporting
    // the event itself. This is a language cue, not a date filter.
    selectFirstFive(ranked,({row})=>{
      const opening=row.opening || "";
      return Number(recentAction.test(opening) && /\b(today|this morning|this afternoon|this evening)\b/i.test(opening));
    });
  }
  // A count may need several related conversations even when their
  // citations are replies. Keep the selected ten, then favor topic
  // agreement over speaker and tense when selecting the first five.
  if (personalEvent && openings && /\b(how many|total)\b/i.test(query) && !/\bago\b/i.test(query)) {
    const top = ranked.slice(0,PRESERVE);
    if (top.some(({row})=>topicBonus(row)>0)) {
      selectFirstFive(ranked,entry=>entry.countScore);
    }
  }
  if (events && perEpisode>1 && ranked.length>5) {
    if (/\b(how many|total)\b/i.test(query)) {
      if (ranked.slice(3,PRESERVE).some(entry=>entry.userOpening)) selectMessagePair(ranked,entry=>entry.countScore);
      if (intent==="personal") includeCountAsides(ranked);
    } else if (/\bor\b/i.test(query) && /\b(first|earlier|later|before|after|order)\b/i.test(query)) {
      selectMessagePair(ranked,durationPriority);
    }
  }
  // Start with unscored candidates in their original relative order.
  const selected = new Set(positions);
  const ordered = [...ranked.map(entry=>entry.row),...rows.filter((_,i)=>!selected.has(i))];
  if (intent!=="personal" || ordered.length<=5) return ordered;
  // First reorder positions 11-40 for personal questions, so a
  // promising later personal account can surface without more model calls
  // on the initial page. Scores and rank positions use the same log scale.
  const tail = ordered.slice(PRESERVE,EXTENDED_DEPTH).map((row,i)=>{
    const user = row.speaker==="user" || row.speaker==="tony";
    const preference = !user ? 0 : pastEvent.test(row.quote.slice(0,700)) ? 1 : 0.5;
    return {row,score:preference-Math.log(PRESERVE+i+1)};
  });
  tail.sort((a,b)=>b.score-a.score);
  const personal=[...ordered.slice(0,PRESERVE),...tail.map(entry=>entry.row),...ordered.slice(EXTENDED_DEPTH)];
  const quantity=quantityQuestion(query,intent,perEpisode);
  if (quantity) includeQuantities(personal,quantity);
  else if (recommendationQuestion(query,intent,perEpisode)) return selectPreferences(personal);
  return personal;
}

export const CONTEXT_DEPTH = 10;
export const DEEP_CONTEXT_DEPTH = 20;

// Bound each model view independently and always reserve the cited text.
// SQL returns the nearest visible neighbors first on each side.
function excerpt(row,extended) {
  const side=(value,before)=>{
    if (!Array.isArray(value)) return value;
    if (!extended) return value[0];
    return (before ? value.toReversed() : value).join("\n");
  };
  const preceding=side(row.preceding,true),following=side(row.following,false);
  const center=row.quote.slice(0,700);
  const room=700-center.length;
  const before=preceding && room>1 ? preceding.slice(-Math.min(extended?300:240,room-1))+"\n" : "";
  const after=following && room>before.length+1 ? "\n"+following.slice(0,room-before.length-1) : "";
  return before+center+after;
}

function contributions(logits,n,weight) {
  checkScores(logits,n);
  const mean=logits.reduce((s,x)=>s+x,0)/n;
  const sd=Math.sqrt(logits.reduce((s,x)=>s+(x-mean)**2,0)/n);
  return logits.map(x=>sd<1e-9 ? 0 : weight*(x-mean)/sd);
}

// A standardized vector has length sqrt(n) or zero. Its dot product
// with the difference of two unit axes is at most sqrt(2*n). Only skip
// a pass if even that swing cannot change the leader. Leave ties to sort.
function decisive(scores,weight) {
  if (!scores.every(Number.isFinite)) return false;
  const best=Math.max(...scores),i=scores.indexOf(best);
  return scores.every((x,j)=>i===j || best-x>weight*Math.sqrt(2*scores.length)+1e-8);
}

export async function contextPage(rows,query,scorePassages=contextualLocal,{extended=false,firstOnly=false,deep=false}={}) {
  if (rows.length<2) return {rows};
  const head=rows.slice(0,CONTEXT_DEPTH);
  const narrow=head.map(row=>excerpt(row,false));
  const wide=extended ? head.map(row=>excerpt(row,true)) : narrow;
  const both=wide.some((text,i)=>text!==narrow[i]);
  const scores=head.map(row=>row.blend_score);
  const add=(logits,weight)=>{
    const values=contributions(logits,head.length,weight);
    for (let i=0;i<head.length;i++) scores[i]+=values[i];
  };
  const extra=deep && !firstOnly ? rows.slice(CONTEXT_DEPTH,DEEP_CONTEXT_DEPTH) : [];
  const tail=extra.map(row=>excerpt(row,extended));
  const views=both ? [wide,narrow] : [wide];
  if (tail.length) views.push(tail);
  const grouped=!firstOnly && views.length>1 && scorePassages.views
    ? await scorePassages.views(query,views) : null;
  let wideScores;
  let partial=firstOnly && decisive(scores,both?1.1:0.7);
  if (!partial) {
    wideScores=grouped ? grouped[0] : await scorePassages(query,wide);
    add(wideScores,0.7);
    if (both) {
      partial=firstOnly && decisive(scores,0.4);
      if (!partial) add(grouped ? grouped[1] : await scorePassages(query,narrow),0.4);
    }
  }
  const ranked=head.map((row,i)=>({row,score:scores[i]}));
  ranked.sort((a,b)=>b.score-a.score);
  if (!deep || firstOnly || rows.length<=CONTEXT_DEPTH) {
    return {partial,rows:[...ranked.map(hit=>hit.row),...rows.slice(CONTEXT_DEPTH)]};
  }

  // Keep the first five and the original quantized batches intact. Score
  // the next ten separately, then normalize both wide lists together.
  const later=grouped ? grouped.at(-1) : await scorePassages(query,tail);
  checkScores(later,extra.length);
  const values=contributions([...wideScores,...later],head.length+extra.length,0.8);
  const fixed=ranked.slice(0,5).map(hit=>hit.row);
  // A fifth related passage can distinguish a sustained discussion from
  // a single matching aside. Skip this signal on sparsely indexed windows.
  const window=[...head,...extra];
  const fifths=window.map(row=>row.fifth ?? 0.4);
  if (fifths.filter(x=>x>0.4).length*2>=window.length) {
    const repeated=contributions(fifths,window.length,0.4);
    for (let i=0;i<window.length;i++) values[i]+=repeated[i];
  }
  const rest=window.map((row,i)=>({row,score:row.blend_score+values[i]}))
    .filter(hit=>!fixed.includes(hit.row)).sort((a,b)=>b.score-a.score);
  return {rows:[...fixed,...rest.map(hit=>hit.row),...rows.slice(DEEP_CONTEXT_DEPTH)]};
}

export async function rankContext(rows,query,scorePassages) {
  return (await contextPage(rows,query,scorePassages)).rows;
}
