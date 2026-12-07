-- Server-side observations of the French calendar. A date without a time is a hint.
create table booking_intake.france_calendar_signals (
  id bigint generated always as identity primary key,
  test_only boolean not null,
  city text not null,
  option_id smallint not null references booking_intake.france_visa_options(id),
  visit_date date not null check (isfinite(visit_date)),
  visit_time time check (visit_time < time '24:00' and extract(second from visit_time) = 0),
  places integer check (places > 0),
  available boolean not null,
  checked_at timestamptz not null check (isfinite(checked_at)),
  unique nulls not distinct (test_only, city, option_id, visit_date, visit_time)
);
create index france_calendar_fresh on booking_intake.france_calendar_signals(test_only, checked_at) where available;

create table booking_intake.france_calendar_lookups (
  request_id bigint not null references booking_intake.requests(id) on delete cascade,
  signal_id bigint not null references booking_intake.france_calendar_signals(id) on delete cascade,
  checked_at timestamptz not null,
  primary key (request_id, signal_id)
);
create table booking_intake.france_slot_holds (
  request_id bigint primary key references booking_intake.requests(id) on delete cascade,
  city text not null,
  visit_date date not null,
  visit_time time not null
);
create index france_slot_holds_by_visit on booking_intake.france_slot_holds(city, visit_date, visit_time);
alter table booking_intake.requests add column review_notice_claimed_at timestamptz;
alter table booking_intake.france_calendar_signals enable row level security;
alter table booking_intake.france_calendar_lookups enable row level security;
alter table booking_intake.france_slot_holds enable row level security;
revoke all on booking_intake.france_calendar_signals, booking_intake.france_calendar_lookups, booking_intake.france_slot_holds from public, anon, authenticated;

-- A trusted calendar publisher supplies one opening, fresh observation or closure.
create function booking_intake.record_france_slot(
  p_test_only boolean, p_city text, p_option integer, p_date date, p_time time,
  p_places integer, p_available boolean, p_checked_at timestamptz
) returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if not exists (select 1 from booking_intake.france_visa_options
                 where id = p_option and p_city = any(centres)) then
    raise exception 'Unknown VFS centre and visa option' using errcode = '22023';
  end if;
  insert into booking_intake.france_calendar_signals as previous
    (test_only,city,option_id,visit_date,visit_time,places,available,checked_at)
    values (p_test_only,p_city,p_option,p_date,p_time,p_places,p_available,p_checked_at)
  on conflict (test_only,city,option_id,visit_date,visit_time) do update set
    places = excluded.places,
    available = excluded.available and excluded.checked_at > previous.checked_at,
    checked_at = excluded.checked_at
  where excluded.checked_at > previous.checked_at or (
    excluded.checked_at = previous.checked_at and previous.available and
    (not excluded.available or previous.places is distinct from excluded.places)
  );
  return found;
end
$$;
revoke all on function booking_intake.record_france_slot(boolean,text,integer,date,time,integer,boolean,timestamptz)
  from public, anon, authenticated;

create view booking_intake.france_calendar_candidates with (security_invoker = true) as
  select r.id as request_id, s.id as signal_id, s.test_only, r.people, s.city, v.category, v.vfs_name as subcategory,
         s.visit_date, s.visit_time, s.places, s.checked_at, r.profiles_ready_at, r.time_from, r.time_to
  from booking_intake.france_calendar_signals s
  join booking_intake.requests r on r.visa_option_id = s.option_id and r.profiles_test_only = s.test_only
    and s.city = any(r.cities) and s.visit_date between r.date_from and r.date_to
  join booking_intake.france_visa_options v on v.id = s.option_id and s.city = any(v.centres)
  where s.available and r.route = 'fr_vfs' and r.profiles_ready_at is not null and r.profiles_saved = r.people
    and (s.visit_time is null or s.visit_time between r.time_from and r.time_to)
    and (s.places is null or s.places >= r.people);
revoke all on booking_intake.france_calendar_candidates from public, anon, authenticated;

create function booking_intake.wake_france_intake() returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_catalog.pg_notify('booking_france_changed', '');
  return null;
end
$$;
revoke all on function booking_intake.wake_france_intake() from public, anon, authenticated;
create trigger notify_france_calendar_change after insert or update on booking_intake.france_calendar_signals
  for each row execute function booking_intake.wake_france_intake();
create trigger notify_ready_france_application after update of profiles_ready_at on booking_intake.requests
  for each row when (old.profiles_ready_at is null and new.profiles_ready_at is not null)
  execute function booking_intake.wake_france_intake();
