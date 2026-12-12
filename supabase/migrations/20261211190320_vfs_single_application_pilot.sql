create role booking_vfs_pilot login noinherit connection limit 4;
alter role booking_vfs_pilot set idle_session_timeout = '90s';

create table booking_intake.vfs_pilot (
  singleton boolean primary key default true check (singleton),
  owner_id bigint not null check (owner_id > 0),
  request_id bigint unique references booking_intake.requests(id) on delete restrict
);
revoke all on booking_intake.vfs_pilot from public, anon, authenticated;
insert into booking_intake.vfs_pilot(owner_id)
select owner_id from vfs_owner_auth.login_command where singleton and owner_id is not null;

select vault.create_secret(encode(extensions.gen_random_bytes(32),'base64'),'vfs_pilot_profile_key');
select vault.create_secret(encode(extensions.gen_random_bytes(32),'base64'),'vfs_pilot_booking_key');

create function booking_intake.read_vfs_pilot_config()
returns table(owner_id text, profile_key text, booking_key text)
language sql stable security definer set search_path = '' as $$
  select p.owner_id::text,
    (select decrypted_secret from vault.decrypted_secrets where name='vfs_pilot_profile_key'),
    (select decrypted_secret from vault.decrypted_secrets where name='vfs_pilot_booking_key')
  from booking_intake.vfs_pilot p where singleton
$$;
revoke all on function booking_intake.read_vfs_pilot_config() from public, anon, authenticated, service_role;
grant execute on function booking_intake.read_vfs_pilot_config() to booking_vfs_pilot;

grant usage on schema booking_intake, applicant_intake, booking_private, vfs_owner_auth to booking_vfs_pilot;
grant select on booking_intake.vfs_pilot, booking_intake.profile_handoff,
  booking_intake.requests, booking_intake.france_visa_options, booking_intake.france_calendar_signals,
  booking_intake.france_slot_holds, booking_private.applications, booking_private.slot_usage,
  vfs_owner_auth.prepare_command to booking_vfs_pilot;
grant select (request_id, route, applicant_no, form_version, encrypted_data, owner_tag)
  on applicant_intake.forms to booking_vfs_pilot;
grant update (review_notice_claimed_at,review_by_operator) on booking_intake.requests to booking_vfs_pilot;
grant update (checked_at) on booking_intake.france_calendar_signals to booking_vfs_pilot;
grant insert, update on booking_intake.france_slot_holds, booking_private.applications, booking_private.slot_usage to booking_vfs_pilot;
grant update (status,changed_at) on vfs_owner_auth.prepare_command to booking_vfs_pilot;

create policy vfs_pilot_request on booking_intake.requests for select to booking_vfs_pilot
  using (id=(select request_id from booking_intake.vfs_pilot where singleton)
    and owner_id=(select owner_id from booking_intake.vfs_pilot where singleton));
create policy vfs_pilot_request_review on booking_intake.requests for update to booking_vfs_pilot
  using (id=(select request_id from booking_intake.vfs_pilot where singleton)
    and owner_id=(select owner_id from booking_intake.vfs_pilot where singleton));
create policy vfs_pilot_visa_option on booking_intake.france_visa_options for select to booking_vfs_pilot
  using (id=(select visa_option_id from booking_intake.requests));
create policy vfs_pilot_form on applicant_intake.forms for select to booking_vfs_pilot
  using (route='fr_vfs' and request_id=(select id from booking_intake.requests));
create policy vfs_pilot_application on booking_private.applications for all to booking_vfs_pilot
  using (request_key='fr_vfs' and owner_id='fr-intake:'||(select id::text from booking_intake.requests));
create policy vfs_pilot_holds on booking_intake.france_slot_holds for all to booking_vfs_pilot
  using (request_id=(select id from booking_intake.requests));
create policy vfs_pilot_signals on booking_intake.france_calendar_signals for select to booking_vfs_pilot
  using (not test_only and option_id=(select visa_option_id from booking_intake.requests));
create policy vfs_pilot_signal_lock on booking_intake.france_calendar_signals for update to booking_vfs_pilot
  using (not test_only and option_id=(select visa_option_id from booking_intake.requests)) with check (false);
create policy vfs_pilot_slot_usage on booking_private.slot_usage for all to booking_vfs_pilot
  using (exists (select 1 from booking_intake.profile_handoff h
    where not h.profiles_test_only and city=any(h.cities) and appointment_date between h.date_from and h.date_to
      and appointment_time between h.time_from and h.time_to
      and booking_private.slot_usage.category=pg_catalog.format('[%s,%s,%s]',
        to_json('live'::text),to_json(h.category),to_json(h.subcategory))));

alter table vfs_owner_auth.prepare_command enable row level security;
create policy vfs_pilot_prepare on vfs_owner_auth.prepare_command for all to booking_vfs_pilot
  using (owner_id=(select owner_id from booking_intake.vfs_pilot where singleton)
    and request_id=(select id from booking_intake.requests));
