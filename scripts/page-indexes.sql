-- Keep sandbox migrations from falling through to public if a table is missing.
do $$
begin
  execute format('create index if not exists nodes_recent_page_idx
    on %I.nodes (created_at desc, id)', current_schema());
end;
$$;
