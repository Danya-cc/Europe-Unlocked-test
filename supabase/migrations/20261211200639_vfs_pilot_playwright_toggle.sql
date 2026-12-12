alter table booking_intake.vfs_pilot
  add column playwright_enabled boolean not null default true,
  add column playwright_changed_at timestamptz;

create function vfs_owner_auth.check_playwright_before_claim()
returns trigger language plpgsql security definer set search_path = '' as $$
declare settings booking_intake.vfs_pilot%rowtype;
begin
  select * into settings from booking_intake.vfs_pilot
    where singleton and owner_id=new.owner_id for share;
  if not found or not settings.playwright_enabled
    or (settings.playwright_changed_at is not null and old.changed_at <= settings.playwright_changed_at) then
    return null;
  end if;
  return new;
end
$$;
revoke all on function vfs_owner_auth.check_playwright_before_claim() from public, anon, authenticated;
create trigger check_playwright_before_claim
  before update of status on vfs_owner_auth.prepare_command
  for each row when (old.status='pending' and new.status='running')
  execute function vfs_owner_auth.check_playwright_before_claim();
