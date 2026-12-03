create table posting.vms_delivery_state (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default true,
  checked_at timestamptz,
  slots jsonb not null default '[]'::jsonb
);
insert into posting.vms_delivery_state(singleton) values (true);

create table posting.vms_test_deliveries (
  checked_at timestamptz primary key,
  observed_at timestamptz not null,
  status text not null check (status in ('reserved','sent','rejected','unknown')),
  telegram_message_id bigint,
  new_slots integer not null check (new_slots > 0)
);
alter table posting.vms_delivery_state enable row level security;
alter table posting.vms_test_deliveries enable row level security;
revoke all on posting.vms_delivery_state, posting.vms_test_deliveries from public, anon, authenticated;
