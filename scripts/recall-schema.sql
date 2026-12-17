-- Hash keys stay small even when a saved title exceeds the B-tree entry limit.
-- Recall also compares the full title, so a hash collision cannot create a match.
-- Qualify the table so a missing sandbox prerequisite cannot fall back to public.
do $$
begin
  execute format('create index if not exists nodes_title_lookup_idx on %I.nodes (md5(lower(title)))', current_schema());
end;
$$;

create or replace function bump_reading_revision() returns trigger language plpgsql as $$
begin
  new.reading_revision := old.reading_revision + 1;
  return new;
end;
$$;

do $$
begin
  execute format('alter table %I.nodes add column if not exists reading_revision bigint not null default 0', current_schema());
  -- Older databases already increment the revision in their invalidation trigger.
  if not exists (select 1 from pg_trigger where tgrelid = format('%I.nodes',current_schema())::regclass
      and tgname = 'invalidate_node_embedding') then
    execute format('create or replace trigger bump_reading_revision
      before update of title, raw, body on %I.nodes for each row
      when ((old.title, old.raw, old.body) is distinct from (new.title, new.raw, new.body))
      execute function %I.bump_reading_revision()',current_schema(),current_schema());
  end if;
end;
$$;
