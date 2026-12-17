begin;
create schema tbrain_access;
revoke all on schema tbrain_access from public;
create table tbrain_access.grants (
 id uuid primary key default gen_random_uuid(),
 label text not null check (length(label) between 1 and 80),
 digest text unique not null,
 capture boolean not null default false,
 expires timestamptz not null default 'infinity',
 revoked boolean not null default false,
 created timestamptz not null default now(),
 refresh_digest text unique,
 client_id text
);
create table tbrain_access.codes (
 digest text primary key,
 client_id text not null,
 callback text not null,
 challenge text not null,
 capture boolean not null,
 expires timestamptz not null default now()+interval '2 minutes'
);
grant usage on schema tbrain_access to tbrain_hosted_v1;
grant select,insert,update(revoked,refresh_digest,digest,expires) on tbrain_access.grants to tbrain_hosted_v1;
grant select,insert,delete on tbrain_access.codes to tbrain_hosted_v1;
commit;
