import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { captureVisaMetric } from "./page.js";

export const datesBotName = "Europe_Unlocked_Dates_bot";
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

// Функция получения скриншота, распознавания текста через OCR.space (Engine 3) и отправки результата
export async function processScreenshot(chatId, token, telegram, capture = captureVisaMetric) {
  let photo;
  try {
    photo = await capture();
  } catch (error) {
    const reason = /^(?:BROWSERLESS|SOURCE|RENDER)_[A-Z0-9_]+$/.test(error?.message) ? error.message : "RENDER_FAILED";
    console.error("VisaMetric screenshot:", reason);
    return {status: "render_failed", reason};
  }

  const apiKey = Deno.env.get("OCR_SPACE_API_KEY");
  if (!apiKey) {
    console.error("Missing OCR_SPACE_API_KEY");
    return {status: "api_unconfigured"};
  }

  const data = new FormData();
  data.set("file", photo, "visametric.png");
  data.set("OCREngine", "3"); // Используем Engine 3 (лучше для скриншотов и таблиц)
  data.set("language", "auto"); // Можно сменить на "ger" (немецкий) или "rus" (русский)

  let ocrText = "";
  try {
    const resp = await fetch("https://api.ocr.space/parse/image", {
      method: "POST",
      headers: { "apikey": apiKey },
      body: data,
    });
    
    const body = await resp.json();
    
    if (!resp.ok || body.IsErroredOnProcessing) {
      console.error("OCR API error:", body?.ErrorMessage || resp.statusText);
      return {status: "api_rejected"};
    }

    ocrText = body?.ParsedResults?.[0]?.ParsedText || "";
    ocrText = ocrText.trim();

    if (!ocrText) {
      return {status: "ocr_empty"};
    }
  } catch (error) {
    console.error("OCR API network error:", error?.message ?? "NETWORK");
    return {status: "api_failed", reason: error?.message ?? "NETWORK"};
  }

  // Отправляем распознанный текст в Telegram
  // Обрезаем до 3500 символов, оставляя место для заголовка (лимит TG - 4096)
  const safeText = ocrText.slice(0, 3500); 
  const finalMessage = `🔍 <b>Результат распознавания (Engine 3):</b>\n\n${safeText}`;
  
  try {
    const sent = await telegram(token, "sendMessage", {
      chat_id: chatId,
      text: finalMessage,
      parse_mode: "HTML"
    });

    if (sent?.chat?.type === "private" && String(sent.chat.id) === String(chatId) &&
        Number.isSafeInteger(sent.message_id) && sent.message_id > 0) {
      return {status: "sent", messageId: sent.message_id};
    }
    return {status: "unconfirmed"};
  } catch (error) {
    const message = error?.message ?? "";
    if (/^sendMessage: .*(chat not found|can't initiate conversation|bot was blocked)/i.test(message)) {
      return {status: "start_required"};
    }
    return {status: message.startsWith("sendMessage: ") ? "rejected" : "unconfirmed"};
  }
}

async function deliver(db, token, telegram, chatId, requestId, notifyOnFailure = Boolean(requestId), backupOnly = false) {
  const result = await processScreenshot(chatId, token, telegram, () => captureVisaMetric(fetch, undefined, backupOnly));
  
  if (result.status === "sent") {
    // last_photo_id теперь хранит message_id текстового сообщения (для защиты от дублей)
    await db`update posting.dates_screenshot_recipient
      set last_result='sent', last_photo_id=${result.messageId}, last_sent_at=now()
      where singleton and chat_id=${chatId} and last_request_id=${requestId}
        and (last_photo_id is null or last_photo_id<${result.messageId})`;
  } else {
    await db`update posting.dates_screenshot_recipient set last_result=${result.status}
      where singleton and chat_id=${chatId} and last_request_id=${requestId}`;
      
    const errorStatuses = ["render_failed", "api_failed", "api_rejected", "ocr_empty", "rejected", "api_unconfigured"];
    if (notifyOnFailure && errorStatuses.includes(result.status)) {
      let failText = "Не удалось обработать свежий скриншот VisaMetric. Попробуйте /germany чуть позже.";
      
      if (result.status === "ocr_empty") {
        failText = "Скриншот получен, но текст на нём не распознан (возможно, дат нет).";
      } else if (result.status === "render_failed") {
        failText = "Не удалось получить снимок страницы VisaMetric. Попробуйте позже.";
      } else if (result.status === "api_rejected" || result.status === "api_failed") {
        failText = "Сервис распознавания текста временно недоступен. Попробуйте позже.";
      } else if (result.status === "api_unconfigured") {
        failText = "Ошибка конфигурации бота: отсутствует API ключ OCR.";
      }

      await telegram(token, "sendMessage", {chat_id: chatId, text: failText});
    }
  }
  return result;
}

async function activate(req, db, token, telegram, url) {
  const action = new URL(req.url).search;
  if (action && !["?action=send", "?action=send-backup"].includes(action)) return new Response(null, {status: 400});
  const ticket = req.headers.get("X-Dates-Ticket") ?? "";
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ticket)) return denied();
  const [recipient] = await db`update posting.dates_screenshot_recipient set setup_ticket=null, setup_until=null
    where singleton and setup_ticket=${ticket}::uuid and setup_until>now()
    returning chat_id,last_request_id`;
  if (!recipient) return denied();
  const me = await telegram(token, "getMe");
  if (!me?.is_bot || me.username?.toLowerCase() !== datesBotName.toLowerCase()) {
    return Response.json({error: "WRONG_BOT"}, {status: 409});
  }
  if (action === "?action=send" || action === "?action=send-backup") {
    const result = await deliver(db, token, telegram, recipient.chat_id, recipient.last_request_id, false, action === "?action=send-backup");
    return Response.json(result);
  }
  const old = await telegram(token, "getWebhookInfo");
  if (old.url && old.url !== url) return Response.json({error: "DIFFERENT_WEBHOOK"}, {status: 409});
  await telegram(token, "setWebhook", {url, secret_token: webhookSecret(token),
    allowed_updates: ["message"], max_connections: 1, drop_pending_updates: false});
  const hook = await telegram(token, "getWebhookInfo");
  if (hook.url !== url) return Response.json({error: "WEBHOOK_UNCONFIRMED"}, {status: 502});

  // Обновлен список статусов для возможности повторной отправки при первичной настройке
  const [first] = await db`update posting.dates_screenshot_recipient set last_result='pending'
    where singleton and chat_id=${recipient.chat_id} and last_request_id=0 and last_photo_id is null
    and last_result in ('idle','render_failed','rejected','start_required','api_unconfigured','api_failed','api_rejected','ocr_empty') returning chat_id`;
  const initial = first ? await deliver(db, token, telegram, first.chat_id, 0) : null;
  return Response.json({webhook: true, initial});
}

export async function handleScreenshots(req, db, token, telegram, url) {
  if (!token) return Response.json({error: "MISSING_DATES_TOKEN"}, {status: 503});
  if (new URL(req.url).pathname.endsWith("/telegram/setup")) return activate(req, db, token, telegram, url);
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
    const job = deliver(db, token, telegram, chatId, requestId).catch(() => console.error("Screenshot delivery interrupted"));
    if (globalThis.EdgeRuntime?.waitUntil) globalThis.EdgeRuntime.waitUntil(job);
    else await job;
  }
  return ok();
}