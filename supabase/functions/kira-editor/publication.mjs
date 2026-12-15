import { channel, telegramMessage } from "./post.mjs";

export function offerButtons(id) {
  return {inline_keyboard: [[{text: "Опубликовать", callback_data: "post:" + id},
    {text: "Отмена", callback_data: "cancel:" + id}]]};
}

export async function publicationChoice(db, config, q, telegram) {
  const owner = q.from?.id;
  const chat = q.message?.chat;
  const match = /^(post|cancel):(\d{1,18})$/.exec(q.data ?? "");
  if (!match || !Number.isSafeInteger(owner) || q.from.is_bot || chat?.type !== "private" || chat.id !== owner) return;
  const [editor] = await db`select owner_id, publication_channel from posting.telegram_editor where singleton`;
  if (String(editor?.owner_id) !== String(owner)) return;
  const answer = text => telegram(config.token, "answerCallbackQuery", {callback_query_id: q.id, text}).catch(() => {});
  const clear = () => telegram(config.token, "editMessageReplyMarkup", {chat_id: owner,
    message_id: q.message.message_id, reply_markup: {inline_keyboard: []}}).catch(() => {});
  const result = await db.begin(async tx => {
    await tx`select pg_advisory_xact_lock(${owner}::bigint)`;
    const [v] = await tx`select r.cancelled, v.id, v.draft_id, v.body, d.status,
      p.telegram_message_id, p.draft_id as reserved,
      v.id=(select max(id) from posting.versions where draft_id=d.id and kind='draft') as latest
      from posting.telegram_replies r join posting.versions v on v.id=r.version_id
      join posting.drafts d on d.id=v.draft_id left join posting.publications p on p.draft_id=d.id
      where r.update_id=${match[2]} and d.owner_id=${owner}`;
    if (v?.telegram_message_id) return {notice: "Этот пост уже опубликован."};
    if (v?.reserved) return {notice: "Отправка уже началась. Перед повторной попыткой проверь канал."};
    if (!v || v.cancelled || !v.latest || v.status !== "editing") return {notice: "Эта кнопка устарела. Открой «Черновик»."};
    if (match[1] === "cancel") {
      await tx`update posting.telegram_replies set cancelled=true where version_id=${v.id}`;
      return {notice: "Публикация отменена. Черновик сохранён."};
    }
    if (!editor.publication_channel || (globalThis.Deno && String(editor.publication_channel) !== Deno.env.get("TEST_POSTING_CHANNEL_ID"))) return {notice: "У бота пока не настроено право публикации."};
    await tx`insert into posting.publications(draft_id,version_id,approved_by) values(${v.draft_id},${v.id},${owner})`;
    await tx`update posting.drafts set status='sending' where id=${v.draft_id}`;
    return {v};
  });
  if (result.notice) {
    await answer(result.notice);
    await clear();
    return;
  }
  await answer("Отправляю в канал.");
  const v = result.v;
  const tell = text => telegram(config.token, "sendMessage", {chat_id: owner, text});
  let sent;
  try {
    sent = await telegram(config.token, "sendMessage", {chat_id: editor.publication_channel,
      ...telegramMessage(v.body), link_preview_options: {is_disabled: true}});
  } catch (error) {
    if (/^TELEGRAM_(400|401|403|429)$/.test(error.message)) {
      await db.begin(async tx => {
        await tx`select pg_advisory_xact_lock(${owner}::bigint)`;
        await tx`delete from posting.publications where draft_id=${v.draft_id} and telegram_message_id is null`;
        await tx`update posting.drafts set status=case when exists
          (select from posting.drafts where owner_id=${owner} and status='editing') then 'archived' else 'editing' end
          where id=${v.draft_id}`;
      });
      await tell("Telegram отклонил публикацию. Проверь права бота или попробуй позже.");
    } else {
      await clear();
      await tell("Telegram не подтвердил доставку. Проверь канал: повторная отправка этой версии заблокирована во избежание дубля.");
    }
    return;
  }
  await db.begin(async tx => {
    await tx`update posting.publications set telegram_message_id=${sent.message_id} where draft_id=${v.draft_id}`;
    await tx`update posting.drafts set status='published', channel_id=${editor.publication_channel} where id=${v.draft_id}`;
  });
  await clear();
  await tell("Опубликовано: https://t.me/" + (sent.chat?.username || channel.slice(1)) + "/" + sent.message_id);
}
