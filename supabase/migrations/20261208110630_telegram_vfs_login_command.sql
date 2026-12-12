create table vfs_owner_auth.login_command (
  singleton boolean primary key default true check (singleton),
  owner_id bigint check (owner_id > 0),
  update_id bigint not null default -1,
  state text not null default 'idle' check (state in ('idle','pending','running','ready','failed')),
  changed_at timestamptz not null default now()
);
revoke all on vfs_owner_auth.login_command from public, anon, authenticated, service_role, booking_vfs_owner_login;
insert into vfs_owner_auth.login_command(singleton) values(true);

create function vfs_owner_auth.claim_login() returns bigint
language sql volatile security definer set search_path = '' as $$
  update vfs_owner_auth.login_command set state='running', changed_at=now()
  where singleton and state='pending' and changed_at > now()-interval '2 minutes'
  returning update_id
$$;
create function vfs_owner_auth.finish_login(job bigint, success boolean) returns void
language sql volatile security definer set search_path = '' as $$
  update vfs_owner_auth.login_command set state=case when success then 'ready' else 'failed' end, changed_at=now()
  where singleton and update_id=job and state='running'
$$;
revoke all on function vfs_owner_auth.claim_login(), vfs_owner_auth.finish_login(bigint,boolean)
  from public, anon, authenticated, service_role;
grant execute on function vfs_owner_auth.claim_login(), vfs_owner_auth.finish_login(bigint,boolean)
  to booking_vfs_owner_login;
