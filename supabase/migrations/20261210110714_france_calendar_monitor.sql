create table booking_calendar.monitor (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  next_check timestamptz not null default now(),
  checked_at timestamptz,
  blocked_until timestamptz,
  result text not null default 'idle'
);
insert into booking_calendar.monitor default values;

create table booking_calendar.block_alerts (
  blocked_until timestamptz primary key,
  retry_at timestamptz not null default now(),
  delivered_at timestamptz
);
create table booking_calendar.worker_key (
  singleton boolean primary key default true check (singleton),
  secret uuid not null default gen_random_uuid()
);
insert into booking_calendar.worker_key default values;
revoke all on booking_calendar.monitor, booking_calendar.block_alerts, booking_calendar.worker_key
  from public, anon, authenticated, booking_calendar_publisher;

-- The scheduler wakes only for a due check or an undelivered alert.
create function booking_calendar.wake_monitor() returns void language plpgsql
set search_path = '' as $$
begin
  if exists (select from booking_calendar.monitor where enabled and next_check <= now()
      and (blocked_until is null or blocked_until <= now()))
    or exists (select from booking_calendar.block_alerts where delivered_at is null and retry_at <= now()) then
    perform net.http_post(
      url := 'https://glhdadrnivtjmtpyahem.supabase.co/functions/v1/france-calendar-monitor',
      headers := jsonb_build_object('Content-Type', 'application/json', 'X-Calendar-Key',
        (select secret from booking_calendar.worker_key where singleton)),
      body := '{}'::jsonb, timeout_milliseconds := 45000);
  end if;
end
$$;
revoke all on function booking_calendar.wake_monitor() from public, anon, authenticated, booking_calendar_publisher;
select cron.schedule('booking-france-calendar', '* * * * *', 'select booking_calendar.wake_monitor()');
select cron.alter_job((select jobid from cron.job where jobname='booking-france-calendar'), active := false);
