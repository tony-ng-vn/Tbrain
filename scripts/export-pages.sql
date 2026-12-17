-- Install only after the archive and read projection migrations.
select set_config('search_path', quote_ident(current_schema()) || ', pg_temp', true);
set local lock_timeout = '5s';
lock table archive_records in share row exclusive mode;

create table if not exists archive_export_pages (
  archive_id uuid references archive_records(id),
  start_unit integer not null check (start_unit >= 0),
  end_unit integer not null check (end_unit > start_unit),
  total_units integer not null check (total_units >= end_unit),
  media_type text not null,
  content text not null check (octet_length(content) between 1 and 8192),
  primary key (archive_id,start_unit)
);

-- Cut UTF-8 bytes only at character boundaries. API offsets count UTF-16
-- code units, so supplementary characters contribute one additional unit.
create or replace function split_export_pages(original text)
returns table(first_unit integer, next_unit integer, part text)
language plpgsql immutable strict as $$
declare
  data bytea := convert_to(original,'UTF8');
  pos integer := 0;
  boundary integer;
begin
  first_unit := 0;
  while pos < octet_length(data) loop
    boundary := least(pos + 8192, octet_length(data));
    while boundary < octet_length(data) and (get_byte(data,boundary) & 192) = 128 loop
      boundary := boundary - 1;
    end loop;
    part := convert_from(substring(data from pos+1 for boundary-pos),'UTF8');
    next_unit := first_unit + length(part) + regexp_count(part collate "C", U&'[\+010000-\+10FFFF]');
    return next;
    first_unit := next_unit;
    pos := boundary;
  end loop;
end;
$$;

create or replace function project_export(record_id uuid, original jsonb) returns void
language sql set search_path from current as $$
  insert into archive_export_pages(archive_id,start_unit,end_unit,total_units,media_type,content)
    select record_id,first_unit,next_unit,max(next_unit) over (),original->>'media_type',part
    from split_export_pages(original->>'text')
    on conflict do nothing;
$$;
revoke all on function project_export(uuid,jsonb) from public;

create or replace function project_new_export() returns trigger
language plpgsql security definer set search_path from current as $$
begin
  perform project_export(new.id,new.bundle->'original');
  return null;
end;
$$;
revoke all on function project_new_export() from public;
create or replace trigger archive_export_insert after insert on archive_records
  for each row when (new.bundle ? 'original') execute function project_new_export();

do $$
begin
  perform project_export(a.id,a.bundle->'original') from archive_records a
    where a.bundle ? 'original' and not exists (
      select 1 from archive_export_pages p where p.archive_id=a.id
      having sum(p.end_unit-p.start_unit)=max(p.total_units)
    );

  -- Never expose sandbox data to the hosted role. Require existing full
  -- access to the underlying reads and refuse to bypass row policies.
  if current_schema()='public' and to_regrole('tbrain_hosted_v1') is not null then
    if (select count(*) from pg_class where relnamespace='public'::regnamespace
        and relname in ('nodes','edges','sources','episodes','evidence','archive_records','archive_messages')
        and not relrowsecurity and has_table_privilege('tbrain_hosted_v1',oid,'select')) <> 7 then
      raise exception 'Hosted source permissions are incomplete';
    end if;
    grant select on graph_generation, read_counts, archive_headers, archive_message_meta,
      archive_export_pages to tbrain_hosted_v1;
  end if;
end $$;
