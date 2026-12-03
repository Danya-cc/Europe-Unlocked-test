alter table posting.dates_source_previews add column category_statuses jsonb not null default '{}';
create table posting.almaviva_delivery_state (
  category text primary key check (category in ('Tourism - C','Tourism - C · Premium')),
  enabled boolean not null default true,
  checked_at timestamptz,
  slots jsonb not null default '[]'::jsonb
);
insert into posting.almaviva_delivery_state(category) values ('Tourism - C'),('Tourism - C · Premium');
create table posting.almaviva_deliveries (
  category text not null references posting.almaviva_delivery_state(category),
  checked_at timestamptz not null,
  observed_at timestamptz not null,
  status text not null check (status in ('reserved','sent','rejected','unknown')),
  telegram_message_id bigint,
  new_slots integer not null check (new_slots > 0),
  primary key (category,checked_at)
);
alter table posting.almaviva_delivery_state enable row level security;
alter table posting.almaviva_deliveries enable row level security;
revoke all on posting.almaviva_delivery_state, posting.almaviva_deliveries from public, anon, authenticated;
