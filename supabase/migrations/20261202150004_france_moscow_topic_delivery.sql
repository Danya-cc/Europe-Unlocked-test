create table posting.france_delivery_state (
  category text primary key check (category in ('standard','prime_time')),
  enabled boolean not null default true,
  checked_at timestamptz,
  slots jsonb not null default '[]'::jsonb check (jsonb_typeof(slots)='array')
);
insert into posting.france_delivery_state(category) values ('standard'),('prime_time');
create table posting.france_deliveries (
  category text not null references posting.france_delivery_state(category),
  checked_at timestamptz not null,
  observed_at timestamptz not null,
  status text not null check (status in ('reserved','sent','rejected','unknown')),
  telegram_message_id bigint,
  new_slots integer not null check (new_slots > 0),
  primary key (category,checked_at)
);
alter table posting.france_delivery_state enable row level security;
alter table posting.france_deliveries enable row level security;
revoke all on posting.france_delivery_state, posting.france_deliveries from public, anon, authenticated;
