-- Keep sandbox migrations from falling through to public if a table is missing.
do $$
begin
  execute format('create index if not exists evidence_pending_page_idx
    on %I.evidence (ingested_at desc, id) where embedding is null', current_schema());
  execute format('create index if not exists nodes_recent_page_idx
    on %I.nodes (created_at desc, id)', current_schema());
end;
$$;
