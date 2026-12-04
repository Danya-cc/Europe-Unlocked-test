-- Apply to the private primary database used by the applicant form.
create schema if not exists applicant_intake;
revoke all on schema applicant_intake from public;
create table applicant_intake.forms (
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
