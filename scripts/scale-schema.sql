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

-- The empty profile is the permanent row for each layer. Other rows are
-- indexed nodes grouped by model, so switching models requires no backfill.
create table if not exists read_counts (
  layer text not null check (layer in ('nodes','evidence')),
  profile text not null default '',
  total bigint not null check (total >= 0),
  indexed bigint not null check (indexed between 0 and total),
  primary key (layer,profile)
);
create or replace function node_count_profile(has_vector boolean, config text) returns text
language sql immutable as $$ select case when has_vector then coalesce(':' || config,'') else '' end $$;

insert into read_counts(layer,total,indexed)
  select 'evidence',count(*),count(embedding) from evidence
  on conflict (layer,profile) do update set total=excluded.total,indexed=excluded.indexed;
insert into read_counts(layer,profile,total,indexed)
  select 'nodes',profile,count(present),count(present) filter (where profile <> '') from (
    select node_count_profile(embedding is not null,embedding_config) as profile,true as present from nodes
    union all select '',null
    union all select profile,null from read_counts where layer='nodes'
  ) profiles group by profile
  on conflict (layer,profile) do update set total=excluded.total,indexed=excluded.indexed;

-- Aggregate transition tables once per statement, including bulk imports.
create or replace function maintain_read_counts() returns trigger
language plpgsql security definer set search_path from current as $$
declare
  n bigint := 0;
  i bigint := 0;
begin
  if tg_op='TRUNCATE' then
    update read_counts set total=0,indexed=0 where layer=tg_table_name;
  elsif tg_table_name='evidence' then
    if tg_op in ('UPDATE','DELETE') then
      select -count(*),-count(embedding) into n,i from removed;
    end if;
    if tg_op in ('INSERT','UPDATE') then
      select n+count(*),i+count(embedding) into n,i from added;
    end if;
    if n<>0 or i<>0 then
      update read_counts set total=total+n,indexed=indexed+i where layer='evidence' and profile='';
    end if;
  else
    if tg_op in ('UPDATE','DELETE') then
      update read_counts c set total=total-d.n,indexed=indexed-case when d.profile='' then 0 else d.n end
      from (select node_count_profile(embedding is not null,embedding_config) as profile,count(*) as n
            from removed group by 1) d where c.layer='nodes' and c.profile=d.profile;
    end if;
    if tg_op in ('INSERT','UPDATE') then
      insert into read_counts(layer,profile,total,indexed)
        select 'nodes',profile,count(*),count(*) filter (where profile<>'')
        from (select node_count_profile(embedding is not null,embedding_config) as profile from added) p
        group by profile order by profile
        on conflict (layer,profile) do update set total=read_counts.total+excluded.total,
          indexed=read_counts.indexed+excluded.indexed;
    end if;
  end if;
  return null;
end;
$$;
revoke all on function maintain_read_counts() from public;
do $$
declare
  target text;
begin
  foreach target in array array['nodes','evidence'] loop
    execute format('create or replace trigger count_insert after insert on %I referencing new table as added
      for each statement execute function maintain_read_counts()',target);
    execute format('create or replace trigger count_update after update on %I referencing old table as removed new table as added
      for each statement execute function maintain_read_counts()',target);
    execute format('create or replace trigger count_delete after delete on %I referencing old table as removed
      for each statement execute function maintain_read_counts()',target);
    execute format('create or replace trigger count_truncate after truncate on %I
      for each statement execute function maintain_read_counts()',target);
  end loop;
end $$;
