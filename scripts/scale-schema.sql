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

-- Retain the existing counter layout on upgrades. Only the default
-- bucket is needed to count stored rows. Reset obsolete derived buckets
-- during the same locked recount so old profiles cannot double count.
create table if not exists read_counts (
  layer text not null check (layer in ('nodes','evidence')),
  profile text not null default '',
  total bigint not null check (total >= 0),
  indexed bigint not null check (indexed between 0 and total),
  primary key (layer,profile)
);

insert into read_counts(layer,profile,total,indexed)
  select 'evidence','',count(*),0 from evidence
  union all select 'nodes','',count(*),0 from nodes
  union all select layer,profile,0,0 from read_counts where profile<>''
  on conflict (layer,profile) do update set total=excluded.total,indexed=0;

create or replace function maintain_read_counts() returns trigger
language plpgsql security definer set search_path from current as $$
declare
  n bigint;
begin
  if tg_op='TRUNCATE' then
    update read_counts set total=0 where layer=tg_table_name and profile='';
  elsif tg_op='INSERT' then
    select count(*) into n from added;
  elsif tg_op='DELETE' then
    select -count(*) into n from removed;
  end if;
  if n<>0 then
    update read_counts set total=total+n where layer=tg_table_name and profile='';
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
    -- Updates do not affect totals. Older update triggers safely do nothing.
    execute format('create or replace trigger count_delete after delete on %I referencing old table as removed
      for each statement execute function maintain_read_counts()',target);
    execute format('create or replace trigger count_truncate after truncate on %I
      for each statement execute function maintain_read_counts()',target);
  end loop;
end $$;

-- Derive only display metadata from the retained, already scrubbed transfer.
-- The original and message bodies stay in their existing immutable stores.
create table if not exists archive_headers (
  archive_id uuid primary key references archive_records(id),
  source jsonb not null, coverage jsonb not null, reflection jsonb, relation jsonb,
  original_available boolean not null, redactions jsonb not null, total_messages integer not null
);
create table if not exists archive_message_meta (
  archive_id uuid references archive_headers(archive_id),
  ordinal integer check (ordinal >= 0),
  message jsonb not null check (not (message ? 'text')),
  primary key(archive_id,ordinal)
);
create or replace function project_archive(record_id uuid, packet jsonb, committed jsonb) returns void
language plpgsql set search_path from current as $$
declare
  messages jsonb := packet->'messages';
begin
  insert into archive_headers(archive_id,source,coverage,reflection,relation,original_available,redactions,total_messages)
    values(record_id,packet->'source',packet->'coverage',packet->'reflection',packet->'relation',
      packet ? 'original',committed->'redactions',jsonb_array_length(messages))
    on conflict do nothing;
  insert into archive_message_meta(archive_id,ordinal,message)
    select record_id,idx-1,item-'text' from jsonb_array_elements(messages) with ordinality as m(item,idx)
    on conflict do nothing;
end;
$$;
revoke all on function project_archive(uuid,jsonb,jsonb) from public;
create or replace function project_new_archive() returns trigger
language plpgsql security definer set search_path from current as $$
begin
  perform project_archive(new.id,new.bundle,new.receipt);
  return null;
end;
$$;
revoke all on function project_new_archive() from public;
create or replace trigger archive_project after insert on archive_records
  for each row execute function project_new_archive();

do $$
begin
  perform project_archive(a.id,a.bundle,a.receipt)
    from archive_records a left join archive_headers h on h.archive_id=a.id
    where h.archive_id is null or h.total_messages<>(select count(*) from archive_message_meta where archive_id=a.id);
end $$;
