with terms as not materialized (select websearch_to_tsquery('english', $1) as q),
picked as (
  (select id from nodes cross join terms where fts @@ q
   order by ts_rank(fts, q) desc, created_at desc, id limit 6)
  union
  (select id from nodes order by created_at desc, id limit 2)
), stories as (
  select id, left(type, 40) as type, left(title, 121) as title, created_at,
         left(raw, 601) as raw, left(body, 601) as body
  from nodes join picked using (id)
), ranked_links as (
  -- Select reasons first. Only the eight winners need both endpoint titles.
  -- The small picked arrays let PostgreSQL combine the edge indexes.
  select e.id, e.source, e.target, e.why, e.created_at, ts_rank(e.fts, q) as score
  from edges e cross join terms
  where e.source = any(array(select id from picked))
     or e.target = any(array(select id from picked))
     or e.fts @@ q
  order by score desc, e.created_at desc, e.id limit 8
)
select coalesce((select jsonb_agg(s order by s.created_at desc, s.id) from stories s), '[]') as nodes,
       coalesce((select jsonb_agg(jsonb_build_object(
                    'source', e.source, 'target', e.target, 'why', left(e.why, 321),
                    'source_title', left(a.title, 121), 'target_title', left(b.title, 121)
                  ) order by e.score desc, e.created_at desc, e.id)
                 from ranked_links e join nodes a on a.id = e.source join nodes b on b.id = e.target), '[]') as edges
