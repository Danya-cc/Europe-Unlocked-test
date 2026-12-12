create schema booking_intake;
revoke all on schema booking_intake from public, anon, authenticated;

create table booking_intake.admin_grants (
  digest text primary key,
  action text not null check (action in ('inspect', 'connect')),
  expires_at timestamptz not null
);
create table booking_intake.dialogs (
  owner_id bigint primary key,
  draft jsonb,
  last_message_id bigint not null default 0
);
create table booking_intake.requests (
  id bigint generated always as identity primary key,
  owner_id bigint not null references booking_intake.dialogs(owner_id),
  cities text[] not null check (cardinality(cities) > 0 and cities <@ array['moscow','spb','ekb']::text[]),
  date_from date not null,
  date_to date not null check (date_to >= date_from),
  time_from time not null,
  time_to time not null check (time_to >= time_from),
  people integer not null check (people > 0),
  created_at timestamptz not null default now()
);
create index intake_requests_owner on booking_intake.requests(owner_id,id desc);
create table booking_intake.replies (
  owner_id bigint not null references booking_intake.dialogs(owner_id),
  update_id bigint not null,
  response jsonb not null,
  created_at timestamptz not null default now(),
  primary key (owner_id, update_id)
);
create index intake_replies_created on booking_intake.replies(created_at);
alter table booking_intake.admin_grants enable row level security;
alter table booking_intake.dialogs enable row level security;
alter table booking_intake.requests enable row level security;
alter table booking_intake.replies enable row level security;
revoke all on all tables in schema booking_intake from public, anon, authenticated;
revoke all on all sequences in schema booking_intake from public, anon, authenticated;
