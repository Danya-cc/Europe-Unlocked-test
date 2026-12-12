-- Track delivery of the reply separately from the original card edit.
set local lock_timeout = '5s';

alter table dates_bot.cards
  add column closure_reply_status text
    check (closure_reply_status in ('pending', 'sending', 'sent', 'failed', 'unknown')),
  add column closure_reply_after timestamptz,
  add constraint cards_closure_reply_state_check
    check ((closure_reply_status is null) = (closure_reply_after is null));

create index cards_closure_reply_due
  on dates_bot.cards (closure_reply_after)
  where closure_reply_status in ('pending', 'sending');
