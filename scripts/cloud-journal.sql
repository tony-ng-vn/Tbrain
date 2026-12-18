begin;
create table tbrain_access.journal (
  seq bigint generated always as identity primary key,
  head text unique not null,
  entry jsonb not null,
  assertion jsonb not null
);
revoke all on tbrain_access.journal from public;
-- Permissions
grant select(head,seq) on tbrain_access.journal to tbrain_hosted_v1;
commit;
