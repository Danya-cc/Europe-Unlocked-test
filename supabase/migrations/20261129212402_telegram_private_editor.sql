-- Private drafts have no publishing destination.
alter table posting.drafts alter column channel_id drop not null;

create table posting.telegram_editor (
    singleton boolean primary key default true check (singleton),
    owner_id bigint not null check (owner_id > 0),
    setup_digest text check (setup_digest ~ '^[0-9a-f]{64}$'),
    setup_expires_at timestamptz
);

create table posting.telegram_replies (
    update_id bigint primary key,
    body text not null,
    sending_at timestamptz,
    delivered_at timestamptz
);

alter table posting.telegram_editor enable row level security;
alter table posting.telegram_replies enable row level security;
revoke all on posting.telegram_editor, posting.telegram_replies from public, anon, authenticated;
