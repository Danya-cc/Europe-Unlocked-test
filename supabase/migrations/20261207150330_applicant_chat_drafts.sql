create table applicant_intake.chat_drafts (
  request_id bigint primary key references booking_intake.requests(id) on delete cascade,
  applicant_no integer not null check (applicant_no > 0),
  test_only boolean not null,
  encrypted_data bytea not null
);
alter table applicant_intake.chat_drafts enable row level security;
revoke all on applicant_intake.chat_drafts from public, anon, authenticated;

-- Previously issued web forms can still finish the same participant.
create function applicant_intake.clear_saved_chat_draft() returns trigger
language plpgsql set search_path = '' as $$
begin
  delete from applicant_intake.chat_drafts
   where request_id = new.request_id and applicant_no = new.applicant_no;
  return null;
end;
$$;
revoke all on function applicant_intake.clear_saved_chat_draft() from public, anon, authenticated;
create trigger clear_saved_chat_draft after insert or update of form_version on applicant_intake.forms
  for each row when (new.form_version = 2) execute function applicant_intake.clear_saved_chat_draft();
