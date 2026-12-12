-- The observer can report slot observations. Requests, profiles and candidates
-- stay in private schemas. Give a dedicated login membership in this role.
do $$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'booking_calendar_publisher') then
    create role booking_calendar_publisher nologin;
  end if;
end
$$;
create schema booking_calendar;
revoke all on schema booking_calendar from public, anon, authenticated;
grant usage on schema booking_calendar to booking_calendar_publisher;

create function booking_calendar.publish_france_slot(
  p_test_only boolean, p_city text, p_category text, p_subcategory text,
  p_date date, p_time time, p_places integer, p_available boolean, p_checked_at timestamptz
) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  -- A future observation would displace subsequent openings and closures for this slot.
  if p_checked_at > pg_catalog.clock_timestamp() then
    raise exception 'Calendar observation is in the future' using errcode = '22023';
  end if;
  return booking_intake.record_france_slot(
    p_test_only, p_city,
    (select id from booking_intake.france_visa_options
      where category = p_category and vfs_name = p_subcategory),
    p_date, p_time, case when p_available then p_places end, p_available, p_checked_at
  );
end
$$;
revoke all on function booking_calendar.publish_france_slot(boolean,text,text,text,date,time,integer,boolean,timestamptz)
  from public, anon, authenticated;
grant execute on function booking_calendar.publish_france_slot(boolean,text,text,text,date,time,integer,boolean,timestamptz)
  to booking_calendar_publisher;
