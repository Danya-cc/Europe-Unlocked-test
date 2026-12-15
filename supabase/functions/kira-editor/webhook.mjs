import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { generateDraft } from "./editor.mjs";
import { channel, telegramMessage } from "./post.mjs";
import { offerButtons, publicationChoice } from "./publication.mjs";
import { recognize, voiceInput } from "./voice.mjs";

const buttons = new Map([
  ["Новый пост", "/new"],
  ["Черновик", "/draft"],
  ["Помощь", "/help"],
]);
const replyKeyboard = {
  keyboard: [Array.from(buttons.keys(), text => ({text}))],
  resize_keyboard: true,
  is_persistent: true,
};
const intro = "Пришли тему, вопрос читателя или свои заметки. Я подготовлю черновик в стиле Киры и пришлю его сюда.\n\nЧтобы внести правки, ответь обычным сообщением. Когда захочешь сменить тему, нажми «Новый пост».";
const help = "«Новый пост» — начать работу над другой темой.\n\n«Черновик» — посмотреть последнюю версию поста, над которым мы сейчас работаем.\n\nДля правки просто напиши, что изменить. Например, «сократи вступление и оставь пример».";
const sample = "Напиши короткий пост-памятку о том, как сравнить даты двух гостиничных броней перед поездкой. Только бытовой пример, без визовых требований, клиентских историй и призыва к покупке.";
const json = (data, status = 200) => Response.json(data, {status});

function webhookSecret(token) {
  return createHmac("sha256", token).update("Europe Unlocked/kira-editor/webhook/v1").digest("hex");
}

function safeReason(error) {
  const message = error?.message ?? "";
  if (/^(DEEPSEEK_(\d{3}|FORMAT)|TELEGRAM_\d{3}|EDITORIAL_\w+|BUSY)$/.test(message)) return message;
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return "TIMEOUT";
  return "SERVICE_ERROR";
}

async function telegram(token, method, params = {}) {
  const response = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST", signal: AbortSignal.timeout(12000), headers: {"Content-Type": "application/json"},
    body: JSON.stringify(params),
  });
  if (!response.ok) throw new Error("TELEGRAM_" + response.status);
  const answer = await response.json();
  if (!answer.ok) throw new Error("TELEGRAM_" + (answer.error_code || 500));
  return answer.result;
}

async function activate(req, db, config) {
  const nonce = req.headers.get("X-Setup-Nonce") ?? "";
  if (!/^[0-9a-f]{64}$/.test(nonce)) return json({ok: false}, 403);
  const digest = createHash("sha256").update(nonce).digest("hex");
  const granted = await db`update posting.telegram_editor set setup_digest=null, setup_expires_at=null
    where singleton and setup_digest=${digest} and setup_expires_at > now() returning singleton`;
  if (!granted.length) return json({ok: false}, 403);

  const me = await telegram(config.token, "getMe");
  if (me.username?.toLowerCase() !== "europe_unlocked_posting_test_bot") return json({reason:"WRONG_BOT"}, 409);
  const old = await telegram(config.token, "getWebhookInfo");
  if (old.url && old.url !== config.url) return json({reason:"DIFFERENT_WEBHOOK"}, 409);
  await telegram(config.token, "setWebhook", {
    url: config.url, secret_token: webhookSecret(config.token), allowed_updates: ["message","callback_query"],
    max_connections: 1, drop_pending_updates: false,
  });
  const hook = await telegram(config.token, "getWebhookInfo");
  const status = {username: me.username, webhook: hook.url === config.url,
    allowed_updates: hook.allowed_updates, pending_updates: hook.pending_update_count};
  const target = await telegram(config.token, "getChat", {chat_id: channel});
  if (String(target.id) !== globalThis.Deno?.env.get("TEST_POSTING_CHANNEL_ID") || target.type !== "channel" || target.username?.toLowerCase() !== channel.slice(1).toLowerCase())
    return json({reason:"WRONG_CHANNEL"}, 409);
  const member = await telegram(config.token, "getChatMember", {chat_id: target.id, user_id: me.id});
  status.can_publish = member.status === "creator" || (member.status === "administrator" && member.can_post_messages === true);
  await db`update posting.telegram_editor set publication_channel=${status.can_publish ? target.id : null} where singleton`;
  if (req.headers.get("Content-Type")?.startsWith("audio/")) {
    const blob = await req.blob();
    if (blob.size > 8388608) return json(status, 413);
    try { return json({...status, transcript: await recognize(blob, config.deepseek)}); }
    catch (e) { return json({...status, voice_test: /^ASR_\d+$/.test(e.message) ? e.message : "FAILED"}); }
  }
  try {
    const preview = await generateDraft(db, [], sample, config.deepseek);
    return json({...status, model_test: preview.kind, sample_length: preview.text.length});
  } catch (error) {
    return json({...status, model_test: safeReason(error)});
  }
}

export function privateText(update) {
  const m = update?.message;
  if (!Number.isSafeInteger(update?.update_id) || !Number.isSafeInteger(m?.from?.id) || m.from.is_bot ||
      m.chat?.type !== "private" || m.chat.id !== m.from.id || m.from.id <= 0) return null;
  let text = m.text ?? "";
  // Telegram sends a masked link's address separately from the visible words.
  const links = (m.entities ?? []).filter(e => e.type === "text_link" && /^https?:\/\//iu.test(e.url))
    .sort((a, b) => b.offset - a.offset);
  for (const {offset, length, url} of links) {
    const end = offset + length;
    text = text.slice(0, offset) + "[" + text.slice(offset, end) + "](" + url + ")" + text.slice(end);
  }
  return {id: update.update_id, sender: m.from.id, text: text.trim(), ...(m.voice ? {voice: m.voice} : {})};
}

export async function prepare(tx, owner, text, key) {
  const command = buttons.get(text) ?? text.split(/\s/, 1)[0].split("@", 1)[0];
  if (command === "/start") return intro + "\n\nТему или правку можно надиктовать голосовым до двух минут.";
  if (command === "/help") return help + "\n\nМожно прислать голосовое до двух минут. Под готовым постом выбери «Опубликовать» или «Отмена».";
  if (!text) return "Пришли тему текстом или голосовым сообщением.";
  if (command === "/new") {
    await tx`update posting.drafts set status='archived' where owner_id=${owner} and channel_id is null and status='editing'`;
    return "Начинаем новый пост. Пришли тему или заметки.";
  }
  const [active] = await tx`select id from posting.drafts where owner_id=${owner}
    and channel_id is null and status='editing'`;
  if (command === "/draft") {
    if (active) {
      const [last] = await tx`select body from posting.versions where draft_id=${active.id} and kind='draft'
        order by id desc limit 1`;
      if (last) return last.body;
    }
    return "Готового черновика пока нет. Пришли тему.";
  }
  if (command.startsWith("/")) return intro;
  const history = active ? await tx`select instruction, kind, body from (
    (select id, instruction, kind, body from posting.versions where draft_id=${active.id} order by id limit 1)
    union
    (select id, instruction, kind, body from posting.versions where draft_id=${active.id} and kind='draft' order by id desc limit 1)
    union
    (select id, instruction, kind, body from posting.versions where draft_id=${active.id} order by id desc limit 5)
    ) v order by id` : [];
  let reply;
  try { reply = await generateDraft(tx, history, text, key); }
  catch (error) {
    const why = safeReason(error);
    console.warn("editor", why);
    if (why === "DEEPSEEK_402") return "DeepSeek сообщил, что на API-счёте недостаточно средств. После пополнения пришли тему ещё раз.";
    if (why === "DEEPSEEK_401") return "DeepSeek отклонил ключ. После обновления ключа пришли тему ещё раз.";
    return "Не удалось подготовить ответ. Попробуй прислать сообщение ещё раз.";
  }
  const draft = active ?? (await tx`insert into posting.drafts (owner_id) values (${owner}) returning id`)[0];
  await tx`insert into posting.versions (draft_id,instruction,kind,body)
    values (${draft.id},${text},${reply.kind},${reply.text})`;
  return reply.text;
}

async function privateReply(db, config, msg) {
  const [editor] = await db`select owner_id from posting.telegram_editor where singleton`;
  if (!editor || String(msg.sender) !== String(editor.owner_id)) return;
  const claim = await db.begin(async tx => {
    const [lock] = await tx`select pg_try_advisory_xact_lock(${msg.sender}::bigint) as acquired`;
    if (!lock.acquired) throw new Error("BUSY");
    const [prior] = await tx`select body,sending_at,version_id from posting.telegram_replies where update_id=${msg.id}`;
    if (prior?.sending_at) return null;
    if (prior) {
      await tx`update posting.telegram_replies set sending_at=now() where update_id=${msg.id}`;
      return prior;
    }
    const input = msg.voice ? await voiceInput(msg.voice, config, telegram) : {text: msg.text};
    const body = input.error ?? await prepare(tx, msg.sender, input.text, config.deepseek);
    const [version] = await tx`select v.id from posting.versions v join posting.drafts d on d.id=v.draft_id
      where d.status='editing' and d.channel_id is null and d.owner_id=${msg.sender} and v.kind='draft'
      order by v.id desc limit 1`;
    const [reply] = await tx`insert into posting.telegram_replies (update_id,body,sending_at,version_id)
      values (${msg.id},${body},now(),(select id from posting.versions where id=${version?.id ?? null} and body=${body}))
      returning body,version_id`;
    return reply;
  });
  if (!claim) return;
  try {
    const preview = telegramMessage(claim.body);
    const label = "\n\nКанал для публикации: " + channel;
    const fits = preview.text.length + label.length <= 4096;
    if (claim.version_id && fits) preview.text += label;
    const sent = await telegram(config.token, "sendMessage", {chat_id: msg.sender, ...preview,
      link_preview_options: {is_disabled: true}, reply_markup: claim.version_id && fits ? offerButtons(msg.id) : replyKeyboard});
    if (claim.version_id && !fits) await telegram(config.token, "sendMessage", {chat_id: msg.sender,
      text: label.trim(), reply_parameters: {message_id: sent.message_id}, reply_markup: offerButtons(msg.id)});
  } catch (error) {
    if (safeReason(error) === "TELEGRAM_429") {
      await db`update posting.telegram_replies set sending_at=null where update_id=${msg.id}`;
      throw error;
    }
    // A timeout could follow successful delivery. /draft retrieves the saved copy.
    console.warn("private delivery", safeReason(error));
    return;
  }
  await db`update posting.telegram_replies set delivered_at=now() where update_id=${msg.id}`;
}

export async function handle(req, db, config) {
  if (req.method !== "POST") return json({ok: false}, 405);
  try {
    if (!config.token || !config.deepseek) return json({reason: "MISSING_SECRET"}, 503);
    if (new URL(req.url).pathname.endsWith("/setup")) return await activate(req, db, config);
    const header = req.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
    const expected = webhookSecret(config.token);
    if (!/^[0-9a-f]{64}$/.test(header) ||
        !timingSafeEqual(new TextEncoder().encode(header), new TextEncoder().encode(expected))) {
      return json({ok: false}, 403);
    }
    const update = await req.json();
    if (update.callback_query) {
      await publicationChoice(db, config, update.callback_query, telegram);
      return json({ok: true});
    }
    const msg = privateText(update);
    if (msg) await privateReply(db, config, msg);
    return json({ok: true});
  } catch (error) {
    const reason = safeReason(error);
    console.warn("kira-editor", reason);
    return json({ok: false, reason}, 503);
  }
}
