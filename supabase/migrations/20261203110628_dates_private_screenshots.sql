create table posting.dates_screenshot_recipient (
  singleton boolean primary key default true check (singleton),
  chat_id bigint not null check (chat_id > 0),
  setup_ticket uuid,
  setup_until timestamptz,
  last_request_id bigint not null default 0,
  last_photo_id bigint,
  last_sent_at timestamptz,
  last_result text not null default 'idle'
);

alter table posting.dates_screenshot_recipient enable row level security;
revoke all on posting.dates_screenshot_recipient from public, anon, authenticated;
