-- One ordinary position per lexeme gives the same single-term score.
-- Keep low IDs plus every possible exception. In PostgreSQL's tsvector
-- output commas separate positions, and A/B/C mark non-default weights.
-- Punctuation inside a lexeme can only add a false positive.
set local lock_timeout = '5s';
do $$
begin
  execute format($index$
    create index if not exists evidence_keyword_fts_idx on %I.evidence
    using gin (fts) where id<'10000000-0000-0000-0000-000000000000'::uuid
      or fts::text collate "C" ~ '[,ABC]'
  $index$,current_schema());
end;
$$;
