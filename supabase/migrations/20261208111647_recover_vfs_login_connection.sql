alter role booking_vfs_owner_login connection limit 4;
alter role booking_vfs_owner_login set idle_session_timeout = '90s';

alter table vfs_owner_auth.login_command add column claim_token uuid;

create function vfs_owner_auth.claim_login(token uuid) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare job bigint;
begin
  if token is null then return null; end if;
  update vfs_owner_auth.login_command set state='running', changed_at=now(), claim_token=token
    where singleton and state='pending' and changed_at > now()-interval '2 minutes'
    returning update_id into job;
  if found then return job; end if;
  select update_id into job from vfs_owner_auth.login_command
    where singleton and state='running' and claim_token=token and changed_at > now()-interval '2 minutes';
  return job;
end
$$;
revoke all on function vfs_owner_auth.claim_login(uuid) from public, anon, authenticated, service_role;
grant execute on function vfs_owner_auth.claim_login(uuid) to booking_vfs_owner_login;
