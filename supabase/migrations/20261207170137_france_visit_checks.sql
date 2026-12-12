create table booking_intake.france_visit_checks (
  request_id bigint not null references booking_intake.requests(id) on delete cascade,
  city text not null,
  started_at timestamptz not null,
  primary key (request_id, city)
);
create index france_visit_checks_started on booking_intake.france_visit_checks (started_at desc);
alter table booking_intake.france_visit_checks enable row level security;
revoke all on booking_intake.france_visit_checks from public, anon, authenticated;
