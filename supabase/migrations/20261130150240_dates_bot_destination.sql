create table posting.dates_destination (
  singleton boolean primary key default true check (singleton),
  bot_username text not null,
  chat_id bigint not null,
  topic_id integer not null check (topic_id > 0),
  setup_digest text,
  setup_until timestamptz,
  test_message_id bigint
);
alter table posting.dates_destination enable row level security;
revoke all on posting.dates_destination from public, anon, authenticated;
