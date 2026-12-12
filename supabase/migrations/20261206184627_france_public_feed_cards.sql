create table posting.fr_feed_sources (
  channel text primary key check (channel in ('vfschecker','vfsradar')),
  enabled_since timestamptz not null default now(),
  checked_at timestamptz,
  last_ok timestamptz,
  last_id bigint not null default 0,
  error text
);
insert into posting.fr_feed_sources(channel) values ('vfschecker'),('vfsradar');

create table posting.fr_feed_cards (
  id text primary key,
  city text not null,
  category text not null,
  started_at timestamptz not null,
  observed_at timestamptz not null,
  posts jsonb not null,
  body text not null,
  is_open boolean not null,
  message_id bigint,
  delivered_body text,
  state text not null default 'ready' check (state in ('ready','sending','unknown')),
  retry_at timestamptz not null default now()
);
create index fr_feed_recent on posting.fr_feed_cards(started_at);
create index fr_feed_pending on posting.fr_feed_cards(retry_at) where state <> 'unknown' and body is distinct from delivered_body;
alter table posting.fr_feed_sources enable row level security;
alter table posting.fr_feed_cards enable row level security;
revoke all on posting.fr_feed_sources, posting.fr_feed_cards from public, anon, authenticated;

-- Keep the former country routes available for a future switch.
update posting.vms_delivery_state set enabled=false where enabled;
update posting.almaviva_delivery_state set enabled=false where enabled;
update posting.france_delivery_state set enabled=false where enabled;
