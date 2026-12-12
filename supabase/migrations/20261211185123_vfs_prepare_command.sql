create table vfs_owner_auth.prepare_command (
  singleton boolean primary key default true check (singleton),
  update_id bigint not null,
  owner_id bigint not null check (owner_id > 0),
  request_id bigint not null check (request_id > 0),
  city text not null,
  status text not null check (status in ('pending','running','ready','review_check','unavailable','ineligible','failed')),
  changed_at timestamptz not null default now()
);
revoke all on vfs_owner_auth.prepare_command from public, anon, authenticated, booking_vfs_owner_login;
