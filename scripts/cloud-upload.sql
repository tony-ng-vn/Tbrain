-- Owner provisions independent upload-only tokens. Never reuse an MCP key.
begin;
create table if not exists tbrain_access.upload_keys (
  digest text primary key check (digest ~ '^[0-9a-f]{64}$'),
  source_id uuid not null references public.sources(id),
  revoked boolean not null default false,
  expires timestamptz not null default 'infinity'
);
revoke all on tbrain_access.upload_keys from public;
grant select on tbrain_access.upload_keys to tbrain_hosted_v1;
grant select,insert on public.session_ingest_checkpoints to tbrain_hosted_v1;
commit;
