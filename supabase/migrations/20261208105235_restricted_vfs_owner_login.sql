create role booking_vfs_owner_login login noinherit connection limit 2;

create schema vfs_owner_auth;
revoke all on schema vfs_owner_auth from public, anon, authenticated, service_role;
grant usage on schema vfs_owner_auth to booking_vfs_owner_login;

create function vfs_owner_auth.read_login()
returns table(name text, decrypted_secret text)
language sql stable security definer set search_path = '' as $$
  select s.name, s.decrypted_secret
  from vault.decrypted_secrets as s
  where s.name in ('vfs_france_login_email', 'vfs_france_login_password');
$$;

revoke all on function vfs_owner_auth.read_login()
  from public, anon, authenticated, service_role;
grant execute on function vfs_owner_auth.read_login() to booking_vfs_owner_login;
