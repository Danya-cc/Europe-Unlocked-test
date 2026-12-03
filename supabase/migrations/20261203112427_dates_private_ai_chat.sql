alter table posting.dates_screenshot_recipient
  add column last_chat_message_id bigint not null default 0;

create table posting.dates_chat_turns (
  chat_id bigint not null,
  message_id bigint not null,
  prompt text,
  answer text not null,
  next_part integer not null default 0 check (next_part >= 0),
  delivery text not null default 'ready' check (delivery in ('ready','sending','sent','unknown','failed')),
  primary key (chat_id, message_id)
);
alter table posting.dates_chat_turns enable row level security;
revoke all on posting.dates_chat_turns from public, anon, authenticated;
