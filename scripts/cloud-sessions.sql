begin;
create table tbrain_access.sessions (
  digest text primary key,
  expires timestamptz not null default now()+interval '24 hours'
);
grant select,insert,delete on tbrain_access.sessions to tbrain_hosted_v1;
commit;
