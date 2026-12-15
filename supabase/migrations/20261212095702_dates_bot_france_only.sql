-- Keep existing message IDs, source cursors and in-flight tickets intact.
set local lock_timeout = '5s';

create schema dates_bot;
create schema dates_archive;
revoke all on schema dates_bot, dates_archive from public, anon, authenticated;
comment on schema dates_bot is 'Europe Unlocked Dates Bot — France VFS monitoring';
comment on schema dates_archive is 'Retired Dates Bot data. Not used by running jobs.';

alter table posting.fr_feed_sources set schema dates_bot;
alter table dates_bot.fr_feed_sources rename to sources;
alter table posting.fr_feed_cards set schema dates_bot;
alter table dates_bot.fr_feed_cards rename to cards;
alter table posting.dates_destination set schema dates_bot;
alter table dates_bot.dates_destination rename to destination;
alter table posting.dates_poll_ticket set schema dates_bot;
alter table dates_bot.dates_poll_ticket rename to poll_ticket;
comment on table dates_bot.sources is 'Telegram feed cursors and last successful checks';
comment on table dates_bot.cards is 'France VFS alerts, source posts and Telegram delivery state';
comment on table dates_bot.destination is 'Verified Telegram bot and destination topic';
comment on table dates_bot.poll_ticket is 'Single-use authorization for the scheduled poll';

-- The shared booking catalog remains in posting.
alter table posting.almaviva_deliveries set schema dates_archive;
alter table posting.almaviva_delivery_state set schema dates_archive;
alter table posting.vms_test_deliveries set schema dates_archive;
alter table posting.vms_delivery_state set schema dates_archive;
alter table posting.dates_chat_turns set schema dates_archive;
alter table posting.dates_screenshot_recipient set schema dates_archive;
alter table posting.dates_source_previews set schema dates_archive;
alter table posting.dates_cards set schema dates_archive;
alter table posting.france_deliveries set schema dates_archive;
alter table posting.france_delivery_state set schema dates_archive;
alter table posting.france_radar_samples set schema dates_archive;
revoke all on all tables in schema dates_bot, dates_archive from public, anon, authenticated;

alter function posting.request_dates_preview(text) set schema dates_bot;
alter function dates_bot.request_dates_preview(text) rename to request_poll;
create or replace function dates_bot.request_poll(project_url text)
returns bigint language plpgsql security invoker set search_path = ''
as $function$
declare
  token uuid := gen_random_uuid();
begin
  if project_url is null or project_url <> 'https://glhdadrnivtjmtpyahem.supabase.co' then
    raise exception 'Invalid project URL';
  end if;
  insert into dates_bot.poll_ticket(singleton,ticket,expires_at)
    values(true,token,now()+interval '90 seconds')
    on conflict(singleton) do update set ticket=excluded.ticket,expires_at=excluded.expires_at;
  return net.http_post(url:=project_url || '/functions/v1/dates-bot/sources/collect',
    headers:=jsonb_build_object('Content-Type','application/json','X-Dates-Ticket',token),
    body:='{}'::jsonb,timeout_milliseconds:=45000);
end
$function$;
revoke all on function dates_bot.request_poll(text) from public, anon, authenticated;

do $job$
declare
  prior cron.job%rowtype;
begin
  select * into prior from cron.job where jobname = 'dates-moscow-source-previews';
  if found then
    if prior.command not like 'select posting.request_dates_preview(%' or prior.active then
      raise exception 'Review existing Dates Bot schedule before migration';
    end if;
    perform cron.unschedule(prior.jobid);
    perform cron.alter_job(cron.schedule('dates-france-monitor',prior.schedule,
      replace(prior.command,'posting.request_dates_preview','dates_bot.request_poll')), active := false);
  end if;
end
$job$;
