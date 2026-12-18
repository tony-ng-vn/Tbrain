-- Run as the owner, after cloud-journal.sql. No password is generated.
begin;
create role tbrain_signed_writer nologin noinherit;
grant usage on schema tbrain_access,public to tbrain_signed_writer;
grant select(id,public_key,active) on tbrain_access.passkeys to tbrain_signed_writer;
grant select(digest,revoked,expires,client_id) on tbrain_access.grants to tbrain_signed_writer;
grant select,insert on tbrain_access.journal to tbrain_signed_writer;
grant select on public.nodes,public.node_temporal_state,public.node_temporal_events,
  public.memory_write_receipts to tbrain_signed_writer;
grant insert(type,title,body,raw) on public.nodes to tbrain_signed_writer;
grant insert(node_id,event_type,value_at,occurred_at,raw,origin) on public.node_temporal_events to tbrain_signed_writer;
grant insert on public.memory_write_receipts to tbrain_signed_writer;
grant execute on function tbrain_access.lock_nodes(uuid[]) to tbrain_signed_writer;

revoke execute on function tbrain_access.lock_nodes(uuid[]) from tbrain_hosted_v1;
revoke insert,update,delete,truncate,trigger on all tables in schema public from tbrain_hosted_v1;
do $$
begin
  if exists (select from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p','v','f')
    and (has_any_column_privilege('tbrain_hosted_v1',oid,'INSERT,UPDATE')
         or has_table_privilege('tbrain_hosted_v1',oid,'DELETE,TRUNCATE,TRIGGER'))) then
    raise exception 'Hosted role retains inherited write access';
  end if;
end $$;
commit;
