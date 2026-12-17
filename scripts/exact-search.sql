-- Pair the bounded quote trigram index with the IDs of possibly longer
-- passages. Byte length is cheap even for toasted values. It can include
-- short multibyte strings, but never excludes a passage over 2000 characters.
set local lock_timeout = '5s';
do $$
begin
  execute format($index$
    create index if not exists evidence_long_quote_idx on %I.evidence (id)
    where octet_length(quote)>2000
  $index$,current_schema());
end;
$$;
