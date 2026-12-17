-- Hash keys stay small even when a saved title exceeds the B-tree entry limit.
-- Recall also compares the full title, so a hash collision cannot create a match.
-- Qualify the table so a missing sandbox prerequisite cannot fall back to public.
do $$
begin
  execute format('create index if not exists nodes_title_lookup_idx on %I.nodes (md5(lower(title)))', current_schema());
end;
$$;

-- A null profile is deliberately unknown. Never guess how a legacy vector was built.
-- Reset derived state in the same row update, including edits by older clients.
create or replace function invalidate_node_embedding() returns trigger language plpgsql as $$
begin
  new.reading_revision := old.reading_revision + 1;
  new.embedding := null;
  new.embedding_config := null;
  new.story_revision := null;
  new.story_profile := null;
  new.story_embeddings := null;
  new.story_offsets := null;
  return new;
end;
$$;
do $$
begin
  execute format('alter table %I.nodes
    add column if not exists reading_revision bigint not null default 0,
    add column if not exists embedding_config text,
    add column if not exists story_revision bigint,
    add column if not exists story_profile text,
    add column if not exists story_embeddings vector(768)[],
    add column if not exists story_offsets int4range[]', current_schema());
  execute format('create or replace trigger invalidate_node_embedding
    before update of title, raw, body on %I.nodes for each row
    when ((old.title, old.raw, old.body) is distinct from (new.title, new.raw, new.body))
    execute function %I.invalidate_node_embedding()', current_schema(), current_schema());
end;
$$;
