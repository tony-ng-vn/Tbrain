begin;
create table tbrain_access.passkeys (
  id text primary key, public_key bytea not null, counter bigint not null,
  registered timestamptz not null default now(), active boolean not null default false
);
create unique index one_owner_key on tbrain_access.passkeys(active) where active;
create table tbrain_access.challenges (
  nonce text primary key, binding text not null, expires timestamptz not null default now()+interval '5 minutes'
);
revoke all on tbrain_access.passkeys,tbrain_access.challenges from public;
-- Only a separate administrator can activate or replace the owner's key.
grant select,insert(id,public_key,counter),update(counter) on tbrain_access.passkeys to tbrain_hosted_v1;
grant select,insert,delete on tbrain_access.challenges to tbrain_hosted_v1;
commit;
