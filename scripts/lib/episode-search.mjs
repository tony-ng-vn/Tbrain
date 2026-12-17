import { archiveEvidenceRole, evidenceRoleSql } from "./evidence-provenance.mjs";
import { STOPWORDS } from "./retrieval/text.mjs";

// Natural-language questions use positive terms only. Pass plain words to
// PostgreSQL so punctuation and Boolean operators cannot change the query.
const general = new Set("many much ago total different number currently last first recent past mentioned order years days weeks months".split(" "));
export function episodeTerms(query) {
  const words = query.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter(w => !STOPWORDS.has(w) && w.length <= 64))].slice(0,24);
}

// A filtered HNSW scan can exhaust its neighbors on unrelated sources.
// For small sources, read the eligible episode IDs and their passages once,
// then match words and measure distances inside that set. One extra row at
// each bound detects overflow. An overflowing scope always uses the full
// indexed search. Both branches share the snapshot and visibility rules.
export function archiveScope(t,sourceId,hybrid) {
  const source = `and ($6::uuid is null or e.episode_id in (select id from ${t.episodes} where source_id=$6))`;
  if (!sourceId) return { prefix:"", scan:read=>read(t.evidence,source,false) };
  const prefix = `source_episodes as materialized (
      select id from ${t.episodes} where source_id=$6::uuid limit 33
    ), source_passages as materialized (
      select id,episode_id,fts,speaker,occurred_at
        ${hybrid ? ",embedding,sender_deleted_at,redaction_reason,start_offset,end_offset" : ""}
      from ${t.evidence}
      where (select count(*) from source_episodes)<=32
        and episode_id=any(array(select id from source_episodes))
      limit 4097
    ), source_choice as materialized (
      select (select count(*) from source_episodes)<=32
        and (select count(*) from source_passages)<=4096 as bounded
    ), `;
  // Keep each complete query, including its limit, behind a one-time
  // filter. Moving the choice into the evidence scan prevents parallel
  // keyword plans on large sources and sorting after the union loses top-N.
  const scan = read=>`select * from (${read("source_passages","",true)}) scoped
      where (select bounded from source_choice)
    union all
    select * from (${read(t.evidence,source,false)}) indexed
      where not (select bounded from source_choice)`;
  return {prefix,scan};
}

const weightedTerms = `terms as materialized (
      select plainto_tsquery('english',word) as term,
        max(case when word=any($9::text[]) then 0.2 else 1 end) as weight
      from unnest($8::text[]) words(word) group by 1
    )`;

// Each row in counts represents one episode and normalized term. Compute
// rarity once per term and reuse it across episodes. Reward coverage,
// then add half the strongest passage score to favor a useful citation.
// Limit the expensive per-term scoring after the full source, time and role
// checks. Only the selected page needs attribution and original passage text.
export function episodePage(t, scan, eligible, vectorFilters = null, { setSearchBreadth, multiple, deep, history, wide, blend, adjacent, contextual, preview, repeated } = {}) {
  // By default choose citations after paging. Nine times the assistant score
  // reverses the 3:1 user preference for a question about prior advice.
  // For personal questions, prefer a concrete detail when two scores are close.
  const ranking = blend ? "blended" : wide ? "expanded" : vectorFilters ? "fused" : "lexical";
  const citationScore = `p.score * case
        when $10='assistant' and e.speaker='assistant' then 9
        when $10='discussion' and e.speaker='assistant' then 3
        when $10='personal' and e.speaker in ('tony','user')
          and left(e.quote,2048) ~* '\\m(last|yesterday|recently|just|ago|back|since|today|already|this (week|month|year)|[0-9]+)\\M'
          then 1.5
        else 1 end`;
  return `candidates as materialized (
      ${eligible}
    ), ${weightedTerms}, matches as materialized (
      select e.id,e.episode_id,t.term,t.weight,
        ${adjacent ? "e.start_offset,e.end_offset," : ""}
        case when e.speaker in ('tony','user') then 3 else 1 end as strength,
        least(3,round(ts_rank_cd(e.fts,t.term)*10)::integer) as frequency,
        length(e.fts) as size
      from candidates e
      cross join terms t where e.fts @@ t.term
    ), counts as (
      select episode_id,term,sum(strength) as mentions,max(weight) as weight
      from matches group by episode_id,term
    ), rarity as materialized (
      select term,max(weight) * ln(1 +
        (select count(distinct episode_id) from matches)::numeric / count(*)) as importance
      from counts group by term
    ), weights as materialized (
      select episode_id,term,mentions,importance
      from counts join rarity using(term)
    ), totals as (
      select episode_id,sum(importance * mentions / (2+mentions)) as score
      from weights group by episode_id
    ), passages as (
      select m.episode_id,m.id,sum(w.importance * m.strength * m.frequency /
        (2+m.frequency)) / (1+m.size/200.0) as score
      from matches m join weights w using(episode_id,term)
      group by m.episode_id,m.id,m.size
    ), best as (
      select distinct on (episode_id) episode_id,id,score
      from passages order by episode_id,score desc,id
    ), lexical as (
      select b.episode_id,b.id,t.score + b.score/2 as score
      from best b join totals t using(episode_id)
    ), ${vectorFilters ? hybridRanks(scan,vectorFilters,{setSearchBreadth,multiple,wide,repeated}) : ""}
    ${blend ? blendRanks(adjacent) : ""}
    ${multiple ? messagePage(t, ranking, citationScore, deep, history) : `selected as materialized (
      select id,episode_id,score${repeated ? ",candidate_id" : ""} from ${ranking}
      order by score desc,id limit ${preview || "$4"} offset $5
    ), citations as (
      select distinct on (s.episode_id) s.episode_id,p.id
      from selected s join passages p on p.episode_id=s.episode_id
      join ${t.evidence} e on e.id=p.id
      where $10::text <> 'neutral'
      order by s.episode_id, ${citationScore} desc,p.id
    ), ${preview ? "shortlist" : "page"} as materialized (
      select coalesce(c.id,s.id) as id,${contextual ? "s.score as blend_score," : ""}
        ${repeated ? `case when exists(select 1 from candidates where missing)
          then 0.4 else coalesce(n.fifth,0.4) end as fifth,` : ""}
        -row_number() over (order by s.score desc,s.id) as score
      from selected s left join citations c using(episode_id)
      ${repeated ? "left join neighbors n on n.episode_id=s.candidate_id and n.ordinal=1" : ""}
    )${preview ? ", page as materialized (select * from shortlist where score >= -$4::int)" : ""}`}`;
}

// Keep the original history gate. "How much" can also ask about time or
// distance, so require a monetary clue before preferring currency figures.
const moneyTopic = /\b(costs?|paid|prices?|money|dollars?|euros?|budget|cheaper|expensive)\b/i;
const moneyAction = /\bhow much (?:more |less )?(?:did|have) (?:i|we) (?:earn|spend|save|make|raise|pay|spent|earned|saved|made|raised)\b/i;

// Comparing amounts needs a monetary cue. "How much more time did I
// spend" and "how old is my car" do not ask for prices or personal ages.
const personalAge = /\b(?:how old (?:am|was|will|would|should|are|were) (?:i|we)|(?:older|younger) (?:am|was|are|were) (?:i|we)|my age|age of (?:me|us)|what age (?:was|am|will) i|years will i be)\b/i;
const compareAmounts = /\b(?:total|most(?! recent)|difference|more|less|higher|lower)\b/i;
export function quantityQuestion(query,intent,perEpisode) {
  if (intent!=="personal" || !(perEpisode>1)) return null;
  if (personalAge.test(query)) return "age";
  if (compareAmounts.test(query) && (moneyTopic.test(query) || moneyAction.test(query) ||
      /\b(?:pay|income|salary|refund|expenses?)\b/i.test(query))) return "amount";
  return null;
}

export function historyPreference(query,events) {
  if (!events && !/\bdid (?:i|we)\b/i.test(query)) return null;
  if (moneyTopic.test(query) || moneyAction.test(query)) return "amount";
  if (/\b(ago|when|before|after|first|last|earlier|later|since)\b/i.test(query)) return "timeline";
  return "history";
}

// Keyword expansion uses only previously filtered passages. With no keyword
// match the null join key leaves the best indexed neighbor in first place.
// Give each episode's best message its original position. A second equally
// strong message costs 1.5 times that position, a third costs twice as much.
// Ordinary page limits apply to the final ordered list, including lookahead.
function messagePage(t, ranking, citationScore, deep, history) {
  const hybrid = ranking === "fused";
  const cap = hybrid ? "$12" : "$11";
  const source = hybrid ? "combined where within_episode<=$12::int" : "costs";
  const slot = hybrid ? "within_episode" : "slot";
  // Give the first forty results at the five-message cap precedence.
  // The remaining matches then compete on their original cost.
  const protectedRows = deep ? `protected_rows as (
      select *,${slot}<=5 and row_number() over (
        partition by (${slot}<=5) order by cost,slot,pos
      )<=40 as keep from ${source}
    ), ` : "";
  const order = deep ? "keep desc,cost,slot,pos" : "cost,slot,pos";
  // Keep the excerpt bounded and treat explicit currency in either
  // speaker's message as a relevance cue, never as a verified amount.
  const amount = history==="amount"
    ? `* case when left(e.quote,700) ~* '[$\u00a3\u20ac]\\s*\\d|\\d[\\d.,]*\\s*(dollars?|usd|euros?|gbp|eur)\\M' then 0.5 else 1 end`
    : "";
  // A dated follow-up can fill the same slot as an opening. Prefer
  // the opening, and require a closer match for any later report.
  const followUp = history==="timeline"
    ? `or (d.distance<=0.6 and left(e.quote,700) ~* '\\m(yesterday|today|ago|this (week|month|year|morning|afternoon|evening)|last (week|month|year|night))\\M')`
    : "";
  // Preserve the complete model window, including when fewer than forty
  // slots come from the old cap. Only add context after a full window.
  // Reuse the filtered vector scan. Weaker context needs another
  // turn at the normal cutoff and a spare slot in a ranked conversation.
  // Multipliers 6, 4 and 3 divide the effective cost by 1, 1.5 and 2.
  const later = history ? `original_order as (
      select id,cost,pos,row_number() over (order by ${order}) as idx from protected_rows
    ), context_candidates as materialized (
      select o.pos,d.id,d.distance,d.episode_id
      from ordered o
      join distances d on d.episode_id=coalesce(o.episode_id,o.semantic_episode)
      where d.distance>0.55 and d.distance<=0.65
        and exists (select 1 from neighbors n where n.episode_id=d.episode_id)
        and o.pos in (select pos from original_order group by pos having count(*)<$12::int)
        and not exists (select 1 from original_order r where r.id=d.id)
        and (select count(*) from original_order)>=40
    ), extra_context as (
      -- Plan provenance separately from the bounded candidate joins.
      select distinct on (d.pos) d.pos,d.id,d.distance,
        (3*d.pos+20) * case when e.start_offset=0 then 3 else 4 end ${amount} as priority
      from context_candidates d
      join ${t.evidence} e on e.id=d.id
      join ${t.episodes} ep on ep.id=d.episode_id
      join ${t.sources} s on s.id=ep.source_id
      left join ${t.messages} m on m.evidence_id=d.id
      where (e.start_offset=0 ${followUp}) and e.speaker in ('tony','user')
        and (${evidenceRoleSql({ sourceKind:"s.kind", sourceLocator:"ep.source_locator",
          speaker:"e.speaker", archiveId:"m.archive_id" })})='user'
      order by d.pos,(e.start_offset=0) desc,d.distance,d.id
    ), history_order as (
      select r.id,r.idx,case when r.idx<=40 then 0
        when e.speaker in ('tony','user') then r.cost * case when e.start_offset=0 then 3 else 4 end
        else r.cost*6 end ${amount} as priority
      from original_order r left join ${t.evidence} e on r.idx>40 and e.id=r.id
      union all
      -- Treat context like a second citation delayed ten positions.
      -- On equal priority retain existing matches ahead of context.
      select id,(select count(*) from original_order)+row_number() over (order by distance,id),
        priority from extra_context
    ), ` : "";
  const finalOrder = history ? "idx<=40 desc,priority,idx" : order;
  return `ordered as (
      select id,episode_id,${hybrid ? "semantic_episode," : ""}
        row_number() over (order by score desc,id) as pos from ${ranking}
    ), choices as (
      select o.pos,coalesce(p.id,o.id) as id,coalesce(${citationScore},1) as quality
      from ordered o left join passages p on p.episode_id=o.episode_id
      left join ${t.evidence} e on e.id=p.id
    ), numbered as (
      select *,row_number() over w as slot,first_value(quality) over w as strongest
      from choices window w as (partition by pos order by quality desc,id)
    ), costs as (
      select id,slot,pos,case when slot=1 then 2*pos
        when quality>0 then pos * (slot+1) * strongest / quality end as cost
      from numbered where slot<=${cap}::int
    ), ${hybrid ? semanticChoices : ""}${protectedRows}${later}page as materialized (
      select id,-row_number() over (order by ${finalOrder}) as score
      from ${history ? "history_order" : deep ? "protected_rows" : source}
      order by ${finalOrder} limit $4 offset $5
    )`;
}

// Search only the same filtered neighbors that fed the top semantic episodes.
// A paraphrase competes like an extra citation with a four-position delay
// (costs are in half positions). Keep keyword ties ahead of vector hits.
// Deduplicate before counting slots, including when both methods found one ID.
const semanticChoices = `alternatives as (
      select o.pos,n.id,n.ordinal
      from ordered o join neighbors n on n.episode_id=o.semantic_episode
    ), merged as (
      select distinct on (pos,id) id,slot,pos,cost
      from (
        select id,slot,pos,cost from costs
        union all
        select id,12+ordinal,pos,pos*(2+ordinal)+8 from alternatives
      ) hits order by pos,id,cost,slot
    ), combined as (
      select *,row_number() over (partition by pos order by cost,slot) as within_episode
      from merged
    ), `;

// Keep speaker intent in the cache key even when stop-word removal makes
// two questions identical. This is a preference, never an attribution.
const advice = [
  /\byou (?:previously |originally |once |had )?(?:suggested|told|shared|gave|wrote|said|listed|provided|mentioned|recommended|explained|called|sent|showed|described|advised|offered|proposed|created|generated|used|discussed)\b/i,
  /\bdid you (?:suggest|tell|share|give|write|say|list|provide|mention|recommend|explain|call|send|show|describe|advise|offer|propose|create|generate|use|discuss)\b/i,
  /\byour (?:response|answer|advice|suggestions?|recommendations?|list|reply)\b/i,
];

// A shared discussion can be answered by either participant. Cancel the
// 3:1 passage preference without assigning a speaker to the question.
const discussion = /\b(?:our (?:previous|earlier|last|prior) (?:chat|conversation|discussion)|we (?:talked about|discussed|spoke about)|remind me of (?:the|that) (?:name|title|number|address))\b/i;
const personalSubject = /\b(?:my|mine|(?:did|do|have|was|am|can|should|would|could) i|i (?:\w+ed|said|told|chose|bought|paid|took|went|saw|got|made|had))\b/i;

const jointDecision = /\b(?:(?:did|have|should|can) we (?:agree|decide|choose|select|settle|pick|plan|book)|we (?:(?:finally|ultimately|eventually|already) )?(?:agreed|decided|chose|selected|settled|picked|planned|booked))\b/i;

export function episodeParams(terms,query) {
  const intent = advice.some(pattern=>pattern.test(query)) ? "assistant"
    : discussion.test(query) && !personalSubject.test(query) && !jointDecision.test(query) ? "discussion"
    : /\b(i|my|me|mine|we|our|us)\b/i.test(query) ? "personal" : "neutral";
  return [terms,terms.filter(w=>general.has(w)),intent];
}

export const searchBreadthSql = `set_config('hnsw.ef_search',
    greatest(200,current_setting('hnsw.ef_search',true)::int)::text,true)`;

export const BRIEF_DEPTH = 10;

const reply = /^(?:yeah|yes|right|okay|ok|sure|absolutely|definitely|exactly|it|that|no|true|totally|of course|well)\b/i;
const update = /\b(?:instead|now|actually|update|no longer|change\w*|just|cancel\w*|moved|switch\w*|different|going to|reschedul\w*|new|recent\w*)\b/i;

// Use only names visible on the returned citation. In portable archives
// evidence.speaker holds a role, and a quote can mention anyone.
const roleLabel = /^(?:user|assistant|system|tool|developer|unknown)$/i;
const nameWords = text => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

// A list, comparison or hypothetical can depend on several turns even
// when one message scores well above the next.
export const broadQuestion = /\b(?:would|could|might|likely|many|both|different|all|list|multiple|recently|usually|over time|how (?:has|have)|(?:what|which) (?:\w+ )?\w{3,}s)\b/i;

export function speakerMatch(query) {
  const question=" "+nameWords(query).join(" ")+" ";
  return row=>{
    const label=row.source_locator?.startsWith("tbrain:") ? row.message?.speaker : row.speaker;
    const words=nameWords(label??"");
    const name=words.join(" ");
    return !roleLabel.test(name) && question.includes(" "+name+" ") && episodeTerms(name).length ? words : null;
  };
}

function namedBrief(rows,query) {
  const match=speakerMatch(query);
  const names=new Set();
  const head=rows.slice(0,BRIEF_DEPTH).map(row=>{
    const named=match(row);
    if (named) for (const word of named) names.add(word);
    return {row,named};
  });
  if (!names.size) return null;

  // Names often recur across the shortlist. Prefer distinctive topic
  // words and first-person statements over the usual vocabulary bonus.
  const terms=episodeTerms(query).filter(term=>!names.has(term));
  const texts=head.map(({row})=>new Set(episodeTerms(row.quote.slice(0,700))));
  const weights=terms.map(term=>{
    const count=texts.filter(text=>text.has(term)).length;
    return Math.log((head.length+1)/(count+1))/terms.length;
  });
  const ranked=head.map(({row,named},i)=>{
    const topic=terms.reduce((sum,term,j)=>sum+(texts[i].has(term)?weights[j]:0),0);
    const personal=/\b(i|my|me|mine|we|our|us)\b/i.test(row.quote.slice(0,700));
    const score=row.passage_score - 0.16*Math.min(row.vocabulary,24)/24
      + (named?0.02:0) + (personal?0.09:0) + 0.08*topic;
    return {row,score};
  }).sort((a,b)=>b.score-a.score);
  // Keep the entire ranking for paging.
  const best=ranked[0].score;
  const margin=broadQuestion.test(query) ? 0.20 : 0.08;
  const end=ranked.findIndex(hit=>best-hit.score>margin);
  return {rows:[...ranked.map(hit=>hit.row),...rows.slice(BRIEF_DEPTH)],firstPageSize:end<0?null:end};
}

// A score gap can reflect missing vectors. Only shorten a page when
// every keyword candidate has one. Never displace hits past the prefix.
export function briefPassages(rows,query,intent) {
  if (rows.length<2 || rows[0].gap!==0) return {rows,firstPageSize:null};
  if (intent==="neutral") {
    const page=namedBrief(rows,query);
    if (page) return page;
  }
  const head=rows.slice(0,BRIEF_DEPTH).map(row=>{
    const text=row.quote.slice(0,700).replace(/^(?:User|Assistant):\s*/i,"");
    const score=row.passage_score + 0.003*Math.min(40,row.vocabulary)
      + 0.04*Math.min(text.length/300,1) - (text.includes("?")?0.03:0)
      - (reply.test(text)?0.10:0) + (update.test(text)?0.03:0);
    return {row,score};
  }).sort((a,b)=>b.score-a.score);
  const [first,second]=head;
  const close=first.score-second.score<=(intent==="neutral"?0.13:0.07);
  // A correction can be in another conversation. Keep its close peers
  // too, but never let additional conversations expand the search window.
  const other=head.find(hit=>hit.row.episode_id!==first.row.episode_id);
  const alternate=other && first.score-other.score<=0.35 ? other : null;
  // A question addressed to "you" can need both sides of the exchange.
  // Only use attributed user and assistant roles for this preference.
  let counterpart;
  if (/\byou\b/i.test(query)) {
    const role=archiveEvidenceRole(first.row);
    const opposite=role==="user"?"assistant":role==="assistant"?"user":null;
    if (opposite) counterpart=head.find(hit=>archiveEvidenceRole(hit.row)===opposite);
  }
  const selected=[],deferred=[];
  for (const hit of head) {
    const keep=hit===first || (close && second.score-hit.score<=0.075)
      || (alternate && hit.row.episode_id===alternate.row.episode_id && alternate.score-hit.score<=0.11)
      || (hit===counterpart && first.score-hit.score<=0.25);
    (keep?selected:deferred).push(hit.row);
  }
  return {rows:[...selected,...deferred,...rows.slice(BRIEF_DEPTH)],
    firstPageSize:deferred.length?selected.length:null};
}

// Individual passages compete directly. Normalize term coverage by the
// question length, so a long query cannot overwhelm cosine similarity.
// Restrict all scoring to the same eligible rows as hybrid search.
export function passagePage(scan,eligible,filters,setSearchBreadth,wide=false) {
  // A short reply can supply a detail absent from a longer message. With
  // complete keyword embeddings and no user/assistant candidates,
  // remove the vocabulary reward only after the ordinary first batch.
  // Scores can only decrease, so the protected prefix stays intact.
  // Apply the same ordering at every offset, including pages past twenty.
  const relevance = "similarity+0.1*coverage";
  const tail = wide ? `), positions as (
      select *,row_number() over (order by score desc,id) as pos,
        bool_or(speaker in ('tony','user','assistant')) over () as has_roles
      from scored
    ), page as materialized (
      select id,gap,vocabulary,
        case when pos>${BRIEF_DEPTH} and gap=0 and not has_roles and $10='neutral'
          then base_score else score end as score
      from positions` : "";
  // A partial index can leave prior advice competing against embedded
  // questions. Weight the lexical signals by the share of eligible word
  // matches without vectors, saturating at half the shortlist.
  return `${weightedTerms}, lexical as materialized (
      select e.id,e.speaker,e.missing,e.opening,length(e.fts) as vocabulary,
        sum(t.weight)/(select sum(weight) from terms) as coverage
      from (${eligible}) e join terms t on e.fts @@ t.term
      group by e.id,e.speaker,e.missing,e.opening,length(e.fts)
    ), coverage_gap as (
      select least(1.0,coalesce(2.0*avg(missing::int),0))::float8 as gap from lexical
    ), distances as materialized (
      ${neighborScan(scan,filters,setSearchBreadth,true)}
    ), nearby as (
      select id,speaker,opening,vocabulary,1-distance as similarity from distances where distance<=0.6
      order by distance,id limit 200
    ), candidates as (
      select id,coalesce(l.speaker,n.speaker) as speaker,
        coalesce(l.opening,n.opening) as opening,coalesce(l.vocabulary,n.vocabulary) as vocabulary,
        coalesce(similarity,0.4) as similarity,coalesce(coverage,0) as coverage,
        l.missing and l.speaker='assistant' and $10 in ('assistant','discussion') as advice
      from lexical l full join nearby n using(id)
    ), ${wide?"scored as":"page as materialized"} (
      select id,gap,vocabulary,
        ${wide?`speaker,${relevance} as base_score,`:""}
        ${relevance}
        + case
          when $10='assistant' and speaker='assistant' then 0.12
          when $10='personal' and speaker in ('tony','user') then 0.12
          when $10 in ('neutral','discussion') and speaker in ('tony','user') then 0.06
          else 0 end
        + (1-gap)*least(vocabulary,24)/24*case
          when speaker in ('tony','user') or $10='assistant' then 0.24 else 0.16 end
        + gap*(case when opening then 0.08 else 0 end
          + case when advice then 0.2+0.4*coverage else 0.15*coverage end) as score
      from candidates cross join coverage_gap
    ${tail}
      order by score desc,id limit $4 offset $5
    )`;
}

// Keep the nearest-neighbor ORDER BY indexable.
function neighborScan(scan,filters,setSearchBreadth,withDetails=false) {
  // Uncorrelated subquery produces a one-time filter before the HNSW scan.
  const breadth = setSearchBreadth ? `and (select ${searchBreadthSql}) is not null` : "";
  // One long conversation can occupy every nearest slot. Consume up to
  // the search breadth on indexed reads. The small source is already
  // bounded, so let every eligible passage compete before deduplication.
  return scan((table,condition,exact)=>`
      select e.id,e.episode_id,${withDetails ? "e.speaker,e.start_offset=0 as opening,length(e.fts) as vocabulary," : ""}e.embedding <=> $11::vector as distance
      from ${table} e
      where e.embedding is not null ${exact ? "" : breadth} ${filters} ${condition}
      ${exact ? "" : "order by e.embedding <=> $11::vector limit 200"}`);
}

// Collapse duplicate episodes before assigning ranks. Semantic-only hits
// keep their exact neighbor.
// Only keywords supply an episode_id for choosing among lexical passages.
// Reciprocal rank gives the second keyword result at most 0.5 + 0.49.
// This keeps the first eligible keyword result stable even if unindexed.
function hybridRanks(scan, filters, {setSearchBreadth,multiple,wide,repeated}) {
  const neighbors = neighborScan(scan,filters,setSearchBreadth);
  return `
    distances as materialized (
      ${neighbors}
    ), neighbors as materialized (
      select * from (
        select *,row_number() over (partition by episode_id order by distance,id) as ordinal
          ${repeated ? ",1-lead(distance,4) over (partition by episode_id order by distance,id) as fifth" : ""}
        from distances where distance<=${wide ? 0.6 : 0.55}
      ) ranked_neighbors where ordinal<=${multiple ? "$12::int" : "1"}
    ), semantic as (
      select episode_id,id,row_number() over (order by distance,id) as pos
      from neighbors where ordinal=1${wide ? " and distance<=0.55" : ""} order by distance,id limit 20
    ), keywords as (
      select episode_id,id,row_number() over (order by score desc,id) as pos
      from lexical order by score desc,id limit 20
    ), fused as (
      select coalesce(k.id,s.id) as id,k.episode_id,s.episode_id as semantic_episode,
        coalesce(1.0/k.pos,0) + coalesce(0.49/s.pos,0) as score
      from keywords k full join semantic s using (episode_id)
    ),${wide ? expandedRanks : ""}`;
}

// The normal first ten retain their IDs, order and citation selection.
// Adding two puts them above the maximum combined reciprocal score (1+1).
// For every old hit, retain its ID and nullable lexical episode_id.
// A null prevents a wider keyword match replacing a semantic citation.
const expandedRanks = `original as materialized (
      select *,row_number() over (order by score desc,id) as pos from fused
    ), more_keywords as (
      select episode_id,id,score,row_number() over (order by score desc,id) as pos
      from lexical order by score desc,id limit 40
    ), more_semantic as (
      select episode_id,id,distance,row_number() over (order by distance,id) as pos
      from neighbors where ordinal=1 order by distance,id limit 40
    ), expanded as (
      select coalesce(o.id,k.id,s.id) as id,
        case when o.id is null then k.episode_id else o.episode_id end as episode_id,
        coalesce(k.episode_id,s.episode_id) as candidate_id,
        coalesce(k.score,0)::float8 as word_score,
        coalesce(1-s.distance,0.4) as similarity,
        case when o.pos<=10 then o.score+2
          else coalesce(1.0/k.pos,0)+coalesce(1.0/s.pos,0) end as score
      from more_keywords k full join more_semantic s using (episode_id)
      left join original o on coalesce(o.episode_id,o.semantic_episode)=coalesce(k.episode_id,s.episode_id)
    ),`;

// Only use matches that already passed all filters and made the keyword
// shortlist. Materialize coverage once so a nested loop cannot repeat the
// window and JSON work per candidate. Consecutive turns can have two newlines.
// Never join across a larger gap, even if intervening evidence was excluded.
const adjacentCoverage = `clues as (
      select m.episode_id,m.id,m.start_offset,m.end_offset,m.size,
        jsonb_object_agg(m.term::text,w.importance) as words
      from matches m join weights w using(episode_id,term)
      where m.episode_id=any(array(select episode_id from more_keywords))
      group by m.episode_id,m.id,m.start_offset,m.end_offset,m.size
    ), pairs as (
      select *,start_offset-lag(end_offset) over span as gap,
        lag(words) over span as previous,lag(size) over span as previous_size
      from clues window span as (partition by episode_id order by start_offset,end_offset,id)
    ), coverage as materialized (
      select episode_id,max(greatest(
        (select sum(value::float8) from jsonb_each_text(words)) / (1+size/1000.0),
        case when gap between 0 and 2 then
          (select sum(value::float8) from jsonb_each_text(previous || words))
            / (1+(size+previous_size)/1000.0) end
      )) as local_score
      from pairs group by episode_id
    ),`;

// Keep the wide union and its citation choices. A semantic-only citation
// can have a null lexical episode_id, so use candidate_id to attach scores.
function blendRanks(adjacent) {
  const local = "coalesce(c.local_score,0)";
  const words = `coalesce((word_score-avg(word_score) over ()) /
          nullif(stddev_pop(word_score) over (),0),0)`;
  // If coverage cannot distinguish the candidates, keep the original blend.
  const lexical = adjacent ? `case when stddev_pop(${local}) over () > 1e-9 then
          0.4 * (${words}) + 0.6 * (${local}-avg(${local}) over ()) /
            stddev_pop(${local}) over ()
          else ${words} end` : words;
  return `${adjacent ? adjacentCoverage : ""} blended as (
      select e.id,e.episode_id,e.candidate_id,
        case when max(word_score) over ()=0 then similarity else
        ${lexical}
        + 0.8 * greatest(-1,(similarity-avg(similarity) over ()) /
          greatest(0.025,stddev_pop(similarity) over ())) end as score
      from expanded e
      ${adjacent ? "left join coverage c on c.episode_id=e.candidate_id" : ""}
    ),`;
}
