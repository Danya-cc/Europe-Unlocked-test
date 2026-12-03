create table posting.france_radar_samples (
  event_id uuid not null,
  category text not null check (category in ('standard','prime_time')),
  dates jsonb not null check (jsonb_typeof(dates)='array'),
  observed_at timestamptz not null,
  checked_at timestamptz not null,
  radar_post bigint,
  radar_time timestamptz,
  primary key(event_id,dates)
);
alter table posting.france_radar_samples enable row level security;
revoke all on posting.france_radar_samples from public, anon, authenticated;
