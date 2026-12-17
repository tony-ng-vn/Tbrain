import { STOPWORDS } from "./retrieval/text.mjs";

// Natural-language questions use positive terms only. Pass plain words to
// PostgreSQL so punctuation and Boolean operators cannot change the query.
const general = new Set("many much ago total different number currently last first recent past mentioned order years days weeks months".split(" "));
export function episodeTerms(query) {
  const words = query.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter(w => !STOPWORDS.has(w) && w.length <= 64))].slice(0,24);
}

// Count distinct episodes for rarity. Reward coverage across passages,
// then add half the strongest passage score to favor a useful citation.
// Limit the expensive per-term scoring after the full source, time and role
// checks. Only the selected page needs attribution and original passage text.
export function episodePage(t, eligible, vectorFilters = null, widen = false) {
  return `candidates as materialized (
      ${eligible} order by r.score desc,r.id limit 512
    ), terms as materialized (
      select plainto_tsquery('english',word) as term,
        max(case when word=any($9::text[]) then 0.2 else 1 end) as weight
      from unnest($8::text[]) words(word) group by 1
    ), matches as materialized (
      select e.id,e.episode_id,t.term,t.weight,
        case when e.speaker in ('tony','user') then 3 else 1 end as strength,
        least(3,round(ts_rank_cd(e.fts,t.term)*10)::integer) as frequency,
        length(e.fts) as size
      from candidates c join ${t.evidence} e on c.id=e.id
      cross join terms t where e.fts @@ t.term
    ), counts as (
      select episode_id,term,sum(strength) as mentions,max(weight) as weight
      from matches group by episode_id,term
    ), weights as materialized (
      select episode_id,term,mentions,weight * ln(1 +
        (select count(distinct episode_id) from matches)::numeric /
        count(*) over (partition by term)) as importance
      from counts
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
    ), ${vectorFilters ? hybridRanks(t,vectorFilters,widen) : ""}
    page as materialized (
      select id,score from ${vectorFilters ? "fused" : "lexical"}
      order by score desc,id limit $4 offset $5
    )`;
}

export function episodeParams(terms) {
  return [terms,terms.filter(w=>general.has(w))];
}

// Keep the nearest-neighbor ORDER BY indexable. Collapse duplicate episodes
// before assigning ranks. A shared hit keeps its original lexical citation.
// Reciprocal rank gives the second keyword result at most 0.5 + 0.49.
// This keeps the first eligible keyword result stable even if unindexed.
function hybridRanks(t, filters, widen) {
  // Uncorrelated subquery produces a one-time filter before the HNSW scan.
  const breadth = widen ? `and (select set_config('hnsw.ef_search',
    greatest(200,current_setting('hnsw.ef_search',true)::int)::text,true)) is not null` : "";
  return `
    neighbors as materialized (
      select e.id,e.episode_id,e.embedding <=> $10::vector as distance
      from ${t.evidence} e
      where e.embedding is not null ${breadth} ${filters}
      order by e.embedding <=> $10::vector limit 64
    ), closest as (
      select distinct on (episode_id) episode_id,id,distance
      from neighbors where distance <= 0.55
      order by episode_id,distance,id
    ), semantic as (
      select episode_id,id,row_number() over (order by distance,id) as pos
      from closest order by distance,id limit 20
    ), keywords as (
      select episode_id,id,row_number() over (order by score desc,id) as pos
      from lexical order by score desc,id limit 20
    ), fused as (
      select coalesce(k.id,s.id) as id,
        coalesce(1.0/k.pos,0) + coalesce(0.49/s.pos,0) as score
      from keywords k full join semantic s using (episode_id)
    ),`;
}
