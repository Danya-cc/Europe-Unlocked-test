create schema if not exists applicant_intake;
revoke all on schema applicant_intake from public;
create table if not exists applicant_intake.forms (
  request_id bigint not null,
  applicant_no integer not null check (applicant_no >= 1),
  route text not null check (route in ('fr_vfs','de_visametric','it_vms','it_almaviva')),
  owner_tag bytea not null,
  passport_tag bytea not null,
  form_version integer not null default 1,
  encrypted_data bytea not null,
  consent_at timestamptz not null default now(),
  primary key(request_id,applicant_no),
  unique(request_id,passport_tag)
);
alter table applicant_intake.forms enable row level security;
revoke all on applicant_intake.forms from public;
revoke all on schema applicant_intake from anon, authenticated;
revoke all on applicant_intake.forms from anon, authenticated;

alter table booking_intake.requests
  add column profiles_saved integer not null default 0 check (profiles_saved between 0 and people),
  add column profiles_ready_at timestamptz,
  add column profiles_test_only boolean not null default false,
  add constraint booking_profiles_complete check (
    profiles_ready_at is null or (profiles_saved = people and visa_option_id is not null)
  );

-- The handoff contains preferences only. The worker reads passports from the private store.
create view booking_intake.profile_handoff with (security_invoker = true) as
  select r.id, r.owner_id, r.route, r.people, r.cities, v.category, v.vfs_name as subcategory,
         r.date_from, r.date_to, r.time_from, r.time_to, r.profiles_ready_at, r.profiles_test_only
    from booking_intake.requests r
    join booking_intake.france_visa_options v on v.id = r.visa_option_id
   where r.profiles_ready_at is not null and r.route = 'fr_vfs';
revoke all on booking_intake.profile_handoff from public, anon, authenticated;

-- Managed Supabase provides Vault. Standalone PostgreSQL receives the key via its environment.
do $$
begin
  if to_regnamespace('vault') is not null then
    if not exists (select 1 from vault.secrets where name='booking_profile_encryption_v1') then
      perform vault.create_secret(encode(extensions.gen_random_bytes(32),'base64'),
        'booking_profile_encryption_v1', 'Europe Unlocked applicant form encryption key');
    end if;
  end if;
end $$;
