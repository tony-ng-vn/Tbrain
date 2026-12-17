-- Index complete messages only within a bounded byte range. Larger
-- messages stay searchable by ID scan and full substring verification.
set local lock_timeout = '5s';
do $$
begin
  execute format($index$
    create index if not exists evidence_medium_quote_trgm_idx on %I.evidence using gin (quote gin_trgm_ops)
    where octet_length(quote)>2000 and octet_length(quote)<=8192
  $index$,current_schema());
  execute format($index$
    create index if not exists evidence_overflow_quote_idx on %I.evidence (id)
    where octet_length(quote)>8192
  $index$,current_schema());
end;
$$;
