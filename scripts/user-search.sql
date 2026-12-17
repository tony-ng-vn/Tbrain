-- Optional for archives where user messages are a minority. The full
-- provenance check still decides which candidate messages are eligible.
-- Keep fts IS NOT NULL even though @@ already implies it. Without it the
-- planner can use the entire GIN index for a vector-only speaker filter.
set local lock_timeout = '5s';
do $$
begin
  execute format($index$
    create index if not exists evidence_user_fts_idx on %I.evidence
    using gin (fts) where fts is not null and speaker in ('tony','user')
  $index$,current_schema());
end;
$$;
