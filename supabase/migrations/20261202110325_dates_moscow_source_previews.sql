create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table posting.dates_source_previews (
  provider text primary key check (provider in ('vfs','vms','almaviva','visametric')),
  checked_at timestamptz not null,
  status text not null check (status in ('draft','error','stale','no_live_cards','unverified')),
  drafts jsonb not null check (jsonb_typeof(drafts)='array'),
  detail text
);
insert into posting.dates_source_previews values
  ('visametric',now(),'unverified','[]','Перед формой VisaMetric требуется проверочный код. Публичный календарь не подтверждён.');
create table posting.dates_poll_ticket (
  singleton boolean primary key default true check(singleton),
  ticket uuid,
  expires_at timestamptz
);
alter table posting.dates_source_previews enable row level security;
alter table posting.dates_poll_ticket enable row level security;
revoke all on posting.dates_source_previews, posting.dates_poll_ticket from public, anon, authenticated;

-- Cron calls this private function with this deployment's project URL.
-- Each request receives a single-use, short-lived ticket scoped to collecting drafts.
create function posting.request_dates_preview(project_url text) returns bigint
language plpgsql security invoker set search_path = '' as $$
declare
  token uuid := gen_random_uuid();
begin
  if project_url !~ '^https://[a-z]{20}\.supabase\.co$' then
    raise exception 'Invalid project URL';
  end if;
  insert into posting.dates_poll_ticket(singleton,ticket,expires_at)
    values(true,token,now()+interval '90 seconds')
    on conflict(singleton) do update set ticket=excluded.ticket,expires_at=excluded.expires_at;
  return net.http_post(url:=project_url || '/functions/v1/dates-bot/sources/collect',
    headers:=jsonb_build_object('Content-Type','application/json','X-Dates-Ticket',token),
    body:='{}'::jsonb,timeout_milliseconds:=45000);
end $$;
revoke all on function posting.request_dates_preview(text) from public, anon, authenticated;
