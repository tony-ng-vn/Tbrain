-- Apply once after cloud-access.sql. Existing and OAuth grants remain read only.
begin;
alter table tbrain_access.grants add column memory_write boolean not null default false
  check (not memory_write or client_id is null);
grant insert on public.memory_write_receipts to tbrain_hosted_v1;

-- FOR UPDATE requires update privileges. Expose only the ordered lock operation.
create function tbrain_access.lock_nodes(ids uuid[]) returns table(id uuid)
language sql security definer set search_path=pg_catalog as $$
  select n.id from public.nodes n where n.id=any(ids) order by n.id for update
$$;
revoke all on function tbrain_access.lock_nodes(uuid[]) from public;
grant execute on function tbrain_access.lock_nodes(uuid[]) to tbrain_hosted_v1;
commit;
