create schema booking_private;
revoke all on schema booking_private from public, anon, authenticated;

create table booking_private.applications (
  id uuid primary key,
  owner_id text not null check (owner_id <> ''),
  request_key text not null check (request_key <> ''),
  revision integer not null default 1 check (revision > 0),
  status text not null default 'searching' check (status in (
    'searching', 'attempting', 'needs_action', 'uncertain', 'confirmed',
    'delivering', 'delivered', 'stopped', 'expired'
  )),
  private_data bytea not null,
  document bytea,
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, request_key),
  check (status not in ('confirmed', 'delivering', 'delivered') or document is not null)
);
create index applications_owner_created on booking_private.applications (owner_id, created_at desc);
alter table booking_private.applications enable row level security;
revoke all on booking_private.applications from public, anon, authenticated;

create table booking_private.consumed_launches (
  digest bytea primary key check (octet_length(digest) = 32),
  expires_at timestamptz not null
);
create index consumed_launches_expiry on booking_private.consumed_launches (expires_at);
alter table booking_private.consumed_launches enable row level security;
revoke all on booking_private.consumed_launches from public, anon, authenticated;
