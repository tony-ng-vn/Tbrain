-- An alternative to keyword-search.sql. Both have the same cutoff.
-- Preserve all low-ID lexemes. For high IDs, only repetitions and
-- above-default weights can beat a single ordinary occurrence.
set local lock_timeout = '5s';
do $$
declare
  target text := current_schema();
begin
  if to_regclass(format('%I.evidence_compact_keyword_idx',target)) is not null then
    return;
  end if;
  execute format($function$
    create function %I.keyword_terms_v1(id uuid, words tsvector) returns tsvector
    language sql immutable parallel restricted strict
    set search_path = pg_catalog
    return case when id<'10000000-0000-0000-0000-000000000000'::uuid then strip(words)
      else array_to_tsvector(array(
        select lexeme from unnest(words)
        where cardinality(positions)>1 or weights && array['A','B','C']::text[]
      )) end
  $function$,target);
  execute format($index$
    create index evidence_compact_keyword_idx on %I.evidence using gin (%I.keyword_terms_v1(id,fts))
    where id<'10000000-0000-0000-0000-000000000000'::uuid or fts::text collate "C" ~ '[,ABC]'
  $index$,target,target);
end;
$$;
