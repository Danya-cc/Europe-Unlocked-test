create schema posting;
revoke all on schema posting from public;

create table posting.editorial_documents (
    filename text primary key check (filename in ('KIRA_STYLE_GUIDE.md', 'KIRA_POST_AUDIT.md')),
    body text not null check (length(body) > 0),
    sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
    updated_at timestamptz not null default now()
);

create table posting.drafts (
    id bigint generated always as identity primary key,
    owner_id bigint not null,
    channel_id bigint not null,
    status text not null default 'editing'
        check (status in ('editing', 'archived', 'sending', 'published', 'uncertain')),
    created_at timestamptz not null default now()
);
create unique index drafts_one_editing on posting.drafts (owner_id) where status = 'editing';

create table posting.versions (
    id bigint generated always as identity primary key,
    draft_id bigint not null references posting.drafts (id),
    instruction text not null,
    kind text not null check (kind in ('draft', 'question')),
    body text not null check (length(body) > 0),
    created_at timestamptz not null default now(),
    unique (draft_id, id)
);

create table posting.publications (
    draft_id bigint primary key references posting.drafts (id),
    version_id bigint not null,
    approved_by bigint not null,
    approved_at timestamptz not null default now(),
    telegram_message_id bigint,
    foreign key (draft_id, version_id) references posting.versions (draft_id, id)
);

create table posting.poll_offsets (
    bot_id bigint primary key,
    next_update bigint not null,
    updated_at timestamptz not null default now()
);

alter table posting.editorial_documents enable row level security;
alter table posting.drafts enable row level security;
alter table posting.versions enable row level security;
alter table posting.publications enable row level security;
alter table posting.poll_offsets enable row level security;
