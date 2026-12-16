with terms as (select websearch_to_tsquery('english', $1) as q),
picked as (
  (select id from nodes cross join terms where fts @@ q
   order by ts_rank(fts, q) desc, created_at desc, id limit 6)
  union
  (select id from nodes order by created_at desc, id limit 2)
), stories as (
  select id, left(type, 40) as type, left(title, 121) as title, created_at,
         left(raw, 601) as raw, left(body, 601) as body
  from nodes join picked using (id)
), links as (
  select e.source, e.target, left(e.why, 321) as why,
         left(a.title, 121) as source_title, left(b.title, 121) as target_title
  from edges e join nodes a on a.id = e.source join nodes b on b.id = e.target cross join terms
  where e.source in (select id from picked) or e.target in (select id from picked) or e.fts @@ q
  order by ts_rank(e.fts, q) desc, e.created_at desc, e.id limit 8
)
select coalesce((select jsonb_agg(s order by s.created_at desc, s.id) from stories s), '[]') as nodes,
       coalesce((select jsonb_agg(l) from links l), '[]') as edges
