-- Keep every relation in the requested schema, even on a partial installation.
-- Install triggers and initialize projections in the same transaction.
select set_config('search_path', quote_ident(current_schema()) || ', pg_temp', true);
set local lock_timeout = '5s';
lock table nodes, edges, episodes, evidence, archive_records, archive_messages in share row exclusive mode;

create table if not exists graph_generation (
  singleton boolean primary key check (singleton),
  version uuid not null default gen_random_uuid()
);
insert into graph_generation(singleton) values(true) on conflict do nothing;

create or replace function bump_graph_generation() returns trigger
language plpgsql security definer set search_path from current as $$
begin
  update graph_generation set version=gen_random_uuid() where singleton;
  return null;
end;
$$;
revoke all on function bump_graph_generation() from public;
create or replace trigger graph_nodes_changed
  after insert or update of id,type,title,body,raw,created_at or delete or truncate on nodes
  for each statement execute function bump_graph_generation();
create or replace trigger graph_edges_changed
  after insert or update or delete or truncate on edges
  for each statement execute function bump_graph_generation();
