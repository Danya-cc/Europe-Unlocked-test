import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { captureVisaMetric, visaMetricPage } from "./visametric.mjs";
import { sendAnnouncement } from "./notice-ocr.mjs";

export const datesBotName = "Europe_Unlocked_Dates_bot";
const moscowTime = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", year: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const ok = () => new Response(null, {status: 200});
const denied = () => new Response(null, {status: 403});

function webhookSecret(token) {
  return createHmac("sha256", token).update("Europe Unlocked/dates-bot/telegram/v1").digest("hex");
}

function privateMessage(update) {
  const m = update?.message;
  if (!Number.isSafeInteger(update?.update_id) || !Number.isSafeInteger(m?.message_id) || m.message_id < 1 ||
      m.chat?.type !== "private" || !Number.isSafeInteger(m.chat.id) || m.chat.id <= 0 ||
      m.from?.id !== m.chat.id || m.from.is_bot) return null;
  return m;
}

export function screenshotCommand(update) {
  const m = privateMessage(update);
  if (typeof m?.text !== "string") return null;
  const match = /^\/(germany|start)(?:@([a-z0-9_]+))?(?:\s+(germany))?$/i.exec(m.text.trim());
  if (!match || (match[2] && match[2].toLowerCase() !== datesBotName.toLowerCase()) ||
      (match[3] && match[1].toLowerCase() !== "start")) return null;
  return {chatId: m.chat.id, requestId: m.message_id};
}

export async function sendScreenshot(chatId, token, telegram, capture = captureVisaMetric) {
  let photo;
  try {
    photo = await capture();
  } catch (error) {
    console.error("VisaMetric screenshot:", /^RENDER_[A-Z0-9_]+$/.test(error?.message) ? error.message : "RENDER_FAILED");
    return {status: "render_failed"};
  }
  const data = new FormData();
  data.set("chat_id", String(chatId));
  data.set("photo", photo, "visametric.png");
  data.set("caption", "Германия · VisaMetric\nГлавная страница записи · " + moscowTime.format(new Date()) +
    " мск\n\nНовый скриншот — /germany");
  data.set("reply_markup", JSON.stringify({inline_keyboard: [[{text: "Открыть VisaMetric", url: visaMetricPage}]]}));
  try {
    const sent = await telegram(token, "sendPhoto", data);
    if (sent?.chat?.type === "private" && String(sent.chat.id) === String(chatId) &&
        Number.isSafeInteger(sent.message_id) && sent.message_id > 0 && sent.photo?.length > 0) {
      const largest = sent.photo.reduce((a, b) => a.width * a.height >= b.width * b.height ? a : b);
      return {status: "sent", photoId: sent.message_id, width: largest.width, height: largest.height};
    }
    return {status: "unconfirmed"};
  } catch (error) {
    const message = error?.message ?? "";
    if (/^sendPhoto: .*(chat not found|can't initiate conversation|bot was blocked)/i.test(message)) {
      return {status: "start_required"};
    }
    return {status: message.startsWith("sendPhoto: ") ? "rejected" : "unconfirmed"};
  }
}

async function deliver(db, token, telegram, chatId, requestId, ocrKey, notifyOnFailure = Boolean(requestId)) {
  const result = await sendScreenshot(chatId, token, telegram);
  if (result.status === "sent") {
    await db`update posting.dates_screenshot_recipient
      set last_result='sent', last_photo_id=${result.photoId}, last_sent_at=now()
      where singleton and chat_id=${chatId} and last_request_id=${requestId}`;
    result.ocr = await sendAnnouncement(ocrKey, chatId, result.photoId, token, telegram);
    if (result.ocr.status === "delivery_unconfirmed") console.warn("VisaMetric announcement delivery unconfirmed");
  } else {
    await db`update posting.dates_screenshot_recipient set last_result=${result.status}
      where singleton and chat_id=${chatId} and last_request_id=${requestId}`;
    if (notifyOnFailure && ["render_failed", "rejected"].includes(result.status)) {
      await telegram(token, "sendMessage", {chat_id: chatId,
        text: "Не удалось прислать свежий скриншот VisaMetric. Попробуйте /germany чуть позже."});
    }
  }
  return result;
}

async function activate(req, db, token, telegram, url, ocrKey) {
  const action = new URL(req.url).search;
  if (action && !["?action=send", "?action=send-ocr"].includes(action)) return new Response(null, {status: 400});
  const ticket = req.headers.get("X-Dates-Ticket") ?? "";
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ticket)) return denied();
  const [recipient] = await db`update posting.dates_screenshot_recipient set setup_ticket=null, setup_until=null
    where singleton and setup_ticket=${ticket}::uuid and setup_until>now() returning chat_id,last_request_id,last_photo_id`;
  if (!recipient) return denied();
  const me = await telegram(token, "getMe");
  if (!me?.is_bot || me.username?.toLowerCase() !== datesBotName.toLowerCase()) {
    return Response.json({error: "WRONG_BOT"}, {status: 409});
  }
  if (action === "?action=send") {
    const result = await deliver(db, token, telegram, recipient.chat_id, recipient.last_request_id, ocrKey, false);
    return Response.json(result);
  }
  if (action === "?action=send-ocr") {
    if (!recipient.last_photo_id) return Response.json({error:"NO_PHOTO"}, {status:409});
    return Response.json(await sendAnnouncement(ocrKey, recipient.chat_id, Number(recipient.last_photo_id), token, telegram));
  }
  const old = await telegram(token, "getWebhookInfo");
  if (old.url && old.url !== url) return Response.json({error: "DIFFERENT_WEBHOOK"}, {status: 409});
  await telegram(token, "setWebhook", {url, secret_token: webhookSecret(token),
    allowed_updates: ["message"], max_connections: 1, drop_pending_updates: false});
  const hook = await telegram(token, "getWebhookInfo");
  if (hook.url !== url) return Response.json({error: "WEBHOOK_UNCONFIRMED"}, {status: 502});

  // Only the first setup sends a photo. A new private command can always request another.
  const [first] = await db`update posting.dates_screenshot_recipient set last_result='pending'
    where singleton and chat_id=${recipient.chat_id} and last_request_id=0 and last_photo_id is null
    and last_result in ('idle','render_failed','rejected','start_required') returning chat_id`;
  const initial = first ? await deliver(db, token, telegram, first.chat_id, 0, ocrKey) : null;
  return Response.json({webhook: true, initial});
}

export async function handleScreenshots(req, db, token, telegram, url, ocrKey) {
  if (!token) return Response.json({error: "MISSING_DATES_TOKEN"}, {status: 503});
  if (new URL(req.url).pathname.endsWith("/telegram/setup")) return activate(req, db, token, telegram, url, ocrKey);
  const header = req.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
  if (!/^[0-9a-f]{64}$/.test(header) || !timingSafeEqual(Buffer.from(header), Buffer.from(webhookSecret(token)))) {
    return denied();
  }
  const update = await req.json();
  const command = screenshotCommand(update);
  if (!command) return ok();
  const {chatId, requestId} = command;
  // Message IDs increase within this private chat. Telegram retries the same message ID.
  const [claimed] = await db`update posting.dates_screenshot_recipient
    set last_request_id=${requestId},last_result='pending'
    where singleton and chat_id=${chatId} and last_request_id<${requestId} returning singleton`;
  if (claimed) {
    const job = deliver(db, token, telegram, chatId, requestId, ocrKey).catch(() => console.error("Screenshot delivery interrupted"));
    if (globalThis.EdgeRuntime?.waitUntil) globalThis.EdgeRuntime.waitUntil(job);
    else await job;
  }
  return ok();
}
