-- A single statement commits the story, inferred deadline and approved links
-- together. Assign sorted IDs in input order so a refresh preserves tied edges.
with input as (select $1::text::jsonb as p),
story as (
  insert into nodes(type, title, body, raw)
  select p->>'type', p->>'title', p->>'body', p->>'raw' from input
  returning id, type, title, body, raw,
    to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at
), deadline as (
  insert into node_temporal_events(node_id, event_type, value_at, raw, origin)
  select id, 'deadline_set', (p->>'deadlineAt')::timestamptz, raw, p->>'deadlineOrigin'
  from story, input where p->>'deadlineAt' is not null
), requested as materialized (
  select (link->>'targetId')::uuid as target, link->>'why' as why, position
  from input, jsonb_array_elements(p->'connections') with ordinality as links(link, position)
), ids as (
  select id, row_number() over (order by id) as position
  from (select gen_random_uuid() as id from requested) generated
), saved as (
  insert into edges(id, source, target, why)
  select ids.id, story.id, target, why from requested join ids using (position) cross join story
  returning id, source, target, why,
    to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at
)
select json_build_object(
  'node', to_jsonb(story) || jsonb_build_object('due_at', p->>'deadlineAt'),
  'edges', (select coalesce(json_agg(saved order by id), '[]') from saved)
)::text as result from story, input
