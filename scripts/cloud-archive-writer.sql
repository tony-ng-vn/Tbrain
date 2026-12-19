-- Apply once after cloud-isolate.sql. No grants to the reader.
begin;
grant select(digest,expires) on tbrain_access.sessions to tbrain_signed_writer;
grant select(id,exclusions) on public.sources to tbrain_signed_writer;
grant select(id,raw),insert(id,source_id,source_locator,raw,occurred_at,occurred_until)
  on public.episodes to tbrain_signed_writer;
grant insert(id,episode_id,quote,start_offset,end_offset,speaker,occurred_at,redaction_reason)
  on public.evidence to tbrain_signed_writer;
grant select(id,source_id,source_key,revision,digest,stored_digest,receipt),
  insert(id,source_id,source_key,revision,episode_id,parent_id,digest,stored_digest,bundle,receipt)
  on public.archive_records to tbrain_signed_writer;
grant insert(evidence_id,archive_id,ordinal) on public.archive_messages to tbrain_signed_writer;

-- FOR SHARE requires UPDATE privileges. Keep registry changes outside the writer.
create function tbrain_access.lock_archive_source(source_id uuid) returns uuid
language sql security definer set search_path=pg_catalog as $$
  select id from public.sources where id=$1 for share
$$;
revoke all on function tbrain_access.lock_archive_source(uuid) from public;
grant execute on function tbrain_access.lock_archive_source(uuid) to tbrain_signed_writer;
commit;
