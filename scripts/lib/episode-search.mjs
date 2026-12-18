import { STOPWORDS } from "./retrieval/text.mjs";

// Natural-language questions use positive terms only. Pass plain words to
// PostgreSQL so punctuation and Boolean operators cannot change the query.
const general = new Set("many much ago total different number currently last first recent past mentioned order years days weeks months".split(" "));
export function episodeTerms(query) {
  const words = query.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter(w => !STOPWORDS.has(w) && w.length <= 64))].slice(0,24);
}

// A single positive lexeme scores at most one ordinary occurrence on
// every row omitted by keyword-search.sql. Such rows also have a high ID.
// Only accept a full page whose last row must outrank every omitted row.
// Applying the same offset to both scans is safe because the entire
// preceding prefix then outranks the omitted rows, too.
export function keywordScope(t,ranked) {
  const cutoff="'10000000-0000-0000-0000-000000000000'::uuid";
  const once="ts_rank_cd('word:1'::tsvector,'word'::tsquery)";
  // The compact vector contains a subset of original lexemes. Use it
  // just for the index lookup and still score on the original positions.
  const vector=t.keywordTerms ? `${t.keywordTerms}(e.id,e.fts)` : "e.fts";
  const scan=read=>{
    const source="and $6::uuid is null";
    const early=read(t.evidence,`${source}
        ${t.keywordTerms ? "" : `and to_regclass('${t.evidence}_keyword_fts_idx') is not null`}
        and numnode(websearch_to_tsquery('english',$1))=1
        and (e.id<${cutoff} or e.fts::text collate "C" ~ '[,ABC]')`,vector);
    return `with early as materialized (${early}),
      enough as materialized (
        select count(*)=${ranked ? "512" : "$4"} as ok from early
        where score>${once} or (score=${once} and id<${cutoff})
      )
      select * from early where (select ok from enough)
      union all
      select * from (${read(t.evidence,source)}) original where not (select ok from enough)`;
  };
  return {prefix:"",scan};
}

// Read small source scopes once. An overflowing scope uses the full index.
export function archiveScope(t,sourceId,personal) {
  const source = `and ($6::uuid is null or e.episode_id in (select id from ${t.episodes} where source_id=$6))`;
  if (!sourceId) return { prefix:"", scan:read=>read(t.evidence,source) };
  const prefix = `source_episodes as materialized (
      select id from ${t.episodes} where source_id=$6::uuid limit 33
    ), source_passages as materialized (
      select id,episode_id,fts,speaker,occurred_at,sender_deleted_at,redaction_reason${personal?",quote":""}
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
  const scan = read=>`select * from (${read("source_passages","")}) scoped
      where (select bounded from source_choice)
    union all
    select * from (${read(t.evidence,source)}) indexed
      where not (select bounded from source_choice)`;
  return {prefix,scan};
}

const weightedTerms = `terms as materialized (
      select plainto_tsquery('english',word) as term,
        max(weight) as weight
      from unnest($8::text[],$9::numeric[]) words(word,weight) group by 1
    )`;

// Each row in counts represents one episode and normalized term. Compute
// rarity once per term and reuse it across episodes. Reward coverage,
// then add half the strongest passage score to favor a useful citation.
// Limit the expensive per-term scoring after the full source, time and role
// checks. Only the selected page needs full attribution.
export function episodePage(eligible, terms, {mode,per_episode=1,single}, includePriority=false) {
  const messages=mode==="messages";
  // Importance is constant for a term across all episodes. Only the
  // episode totals need the count of mentions within each episode.
  // Within one episode all terms have identical episode frequency. For
  // identifiers, distinguish a specific code from words on every line.
  // Use the actual ranked terms so truncation and cache keys agree.
  const identifier=single && terms.some(w=>/\p{L}\p{N}/u.test(w));
  const unit=identifier ? "id" : "episode_id";
  // A full shortlist can concentrate on common terms. Give a rarer
  // match more weight there, leaving short result sets unchanged.
  // Compute that multiplier once per term, never once per occurrence.
  const weight=messages && terms.length>1
    ? "importance * case when (select count(*) from candidates)=512 then sqrt(importance) else 1 end"
    : "importance";
  // Speaker preference only changes citation order. With one citation per
  // episode, inspect wording after paging. Otherwise score each candidate
  // once, before expanding it into matching terms.
  const afterPaging=!messages && per_episode===1;
  const factor=afterPaging ? "" : ",preference";
  const preference=`case
      when $10='assistant' and e.speaker='assistant' then 9
      when $10='discussion' and e.speaker='assistant' then 3
      when $10='personal' and e.speaker in ('tony','user')
        and left(e.quote,2048) ~* '\\m(last|yesterday|recently|just|ago|back|since|today|already|this (week|month|year)|[0-9]+)\\M'
        then 1.5
      else 1 end`;
  // For a single plain word both stages use the same cover-density
  // score. Each matching episode (or identifier) contributes to the
  // only term, so the frequency ratio is exactly one. Keep the numeric
  // division because ln(2::numeric) uses fewer decimal places.
  const one=terms.length===1 && /^[a-z0-9]+$/.test(terms[0]);
  const score="importance * m.strength * m.frequency / (2+m.frequency)";
  const divisor=messages ? "" : " / (1+m.size/200.0)";
  const candidates=`candidates as materialized (
      select e.id,e.episode_id,
        ${one ? "least(3,round(e.score*10)::integer) as frequency" : "e.fts"},
        case when e.speaker in ('tony','user') then 3 else 1 end as strength,
        ${messages ? `case when e.speaker in ('user','tony','assistant')
          then least(24,greatest(12,length(e.fts))) else 12 end` : "length(e.fts)"} as size,
        ${afterPaging ? "e.speaker,e.quote" : preference+" as preference"}
      from (${eligible}) e
    )`;
  const shared=one ? `${candidates}, rarity as materialized (
      select weight * ln(1 + 1::numeric / 1) as importance
      from unnest($8::text[],$9::numeric[]) words(word,weight)
    ), passages as (
      select m.episode_id,m.id,m.size${factor},(${score})${divisor} as score
      from candidates m cross join rarity
    )` : `${candidates}, ${weightedTerms}, matches as materialized (
      select e.id,e.episode_id,e.strength,e.size,t.term,t.weight${factor},
        least(3,round(ts_rank_cd(e.fts,t.term)*10)::integer) as frequency
      from candidates e
      cross join terms t where e.fts @@ t.term
    ), counts as (
      select episode_id,term,sum(strength) as mentions,max(weight) as weight
      from matches group by episode_id,term
    ), frequencies as (
      select term,max(weight) * ln(1 +
        (select count(distinct ${unit}) from matches)::numeric / count(*)) as importance
      from ${identifier ? "matches" : "counts"} group by term
    ), rarity as materialized (
      select term,${weight} as importance from frequencies
    ), passages as (
      select m.episode_id,m.id,m.size${factor},sum(${score})${divisor} as score
      from matches m join rarity w using(term)
      group by m.episode_id,m.id,m.size${factor}
    )`;
  // Equivalent weighted sums can differ in their last decimal places.
  // Break ties on bounded vocabulary before the five-reply cutoff. Only
  // those five can receive a boost over a stronger lexical match.
  if (messages) return `${shared}, scored as materialized (
      select id,round(score*preference,12) as relevance,size as detail
      from passages
    ), boosted as (
      select id,detail,relevance * case
        when row_number() over (order by relevance desc,detail desc,id)<=5
        then detail else 12 end as priority
      from scored
    ), page as materialized (
      select id,-row_number() over (order by priority desc,detail desc,id) as score${includePriority ? ",priority" : ""}
      from boosted order by priority desc,detail desc,id limit $4 offset $5
    )`;
  // An inlined aggregate can rescan the term counts for every winning
  // passage. Compute all episode totals once for the bounded shortlist.
  const totals=one ? `select episode_id,(select importance from rarity)
        * sum(strength) / (2+sum(strength)) as score
      from candidates group by episode_id`
    : `select episode_id,sum(importance * mentions / (2+mentions)) as score
      from counts join rarity using(term) group by episode_id`;
  return `${shared}, totals as materialized (
      ${totals}
    ), best as (
      select distinct on (episode_id) episode_id,id,score
      from passages order by episode_id,score desc,id
    ), lexical as (
      select b.episode_id,b.id,t.score + b.score/2 as score
      from best b join totals t using(episode_id)
    ), ${per_episode>1 ? groupedPage() : `selected as materialized (
      select id,episode_id,score from lexical
      order by score desc,id limit $4 offset $5
    ), citations as (
      select distinct on (s.episode_id) s.episode_id,p.id
      from selected s join passages p on p.episode_id=s.episode_id
      join candidates e on e.id=p.id
      where $10::text <> 'neutral'
      order by s.episode_id, p.score*${preference} desc,p.id
    ), page as materialized (
      select coalesce(c.id,s.id) as id,
        -row_number() over (order by s.score desc,s.id) as score
      from selected s left join citations c using(episode_id)
    )`}`;
}

function groupedPage() {
  return `ordered as (
      select episode_id,row_number() over (order by score desc,id) as pos from lexical
    ), choices as (
      select o.pos,p.id,p.score*p.preference as quality
      from ordered o join passages p on p.episode_id=o.episode_id
    ), numbered as (
      select *,row_number() over w as slot,first_value(quality) over w as strongest
      from choices window w as (partition by pos order by quality desc,id)
    ), costs as (
      select id,slot,pos,case when slot=1 then 2*pos
        when quality>0 then pos * (slot+1) * strongest / quality end as cost
      from numbered where slot<=$11::int
    ), page as materialized (
      select id,-row_number() over (order by cost,slot,pos) as score from costs
      order by cost,slot,pos limit $4 offset $5
    )`;
}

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

export function episodeParams(query,hints) {
  const intent = advice.some(pattern=>pattern.test(query)) ? "assistant"
    : discussion.test(query) && !personalSubject.test(query) && !jointDecision.test(query) ? "discussion"
    : /\b(i|my|me|mine|we|our|us)\b/i.test(query) ? "personal" : "neutral";
  // Only the question determines speaker intent. Keep its terms first and
  // use the strongest weight per English stem, even across the two lists.
  const primary=episodeTerms(query);
  const terms=hints ? [...new Set([...primary,...episodeTerms(hints)])].slice(0,24) : primary;
  return [terms,terms.map((w,i)=>general.has(w) ? 0.2 : i<primary.length ? 1 : 0.7),intent];
}
