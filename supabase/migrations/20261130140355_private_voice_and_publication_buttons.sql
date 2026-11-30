alter table posting.telegram_editor add column publication_channel bigint;
alter table posting.telegram_replies
  add column version_id bigint references posting.versions(id),
  add column cancelled boolean not null default false;
