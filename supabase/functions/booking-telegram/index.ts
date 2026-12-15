import postgres from "npm:postgres@3.4.10";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { handleUpdate, markDelivered } from "./flow.mjs";

const username = "Europe_Unlocked_test_bot";
const projectUrl = "https://glhdadrnivtjmtpyahem.supabase.co";
if (Deno.env.get("SUPABASE_URL")?.replace(/\/$/, "") !== projectUrl) {
  throw new Error("This deployment requires the Europe Unlocked test project");
}
const webhookUrl = projectUrl + "/functions/v1/booking-telegram";
const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false, connect_timeout: 7, idle_timeout: 15 });

class TelegramError extends Error {
  readonly method: string;
  readonly status: number;
  constructor(method: string, status: number) {
    super("Telegram request failed");
    this.method = method;
    this.status = status;
  }
}

async function telegram(token: string, method: string, body: Record<string, unknown> = {}) {
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000), redirect: "error",
    });
    const payload = await response.json();
    if (!response.ok || payload?.ok !== true) {
      throw new TelegramError(method, Number.isInteger(payload?.error_code) ? payload.error_code : response.status);
    }
    return payload.result;
  } catch (error) {
    if (error instanceof TelegramError) throw error;
    throw new TelegramError(method, 0);
  }
}

function webhookSecret(token: string) {
  return createHmac("sha256", token).update("Europe Unlocked test/booking-telegram/webhook/v1").digest("hex");
}

async function webhookInfo(token: string) {
  const info = await telegram(token, "getWebhookInfo");
  if (typeof info?.url !== "string") throw new TelegramError("getWebhookInfo", 0);
  const state = !info.url ? "empty" : info.url === webhookUrl ? "ours" : "foreign";
  return { webhook: state, host: info.url ? new URL(info.url).hostname : null, pending: info.pending_update_count };
}

async function administer(request: Request, action: string, token: string | undefined) {
  const nonce = request.headers.get("X-Setup-Nonce") ??
    request.headers.get("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1] ?? "";
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(nonce)) return new Response(null, { status: 403 });
  const digest = createHash("sha256").update(nonce).digest("hex");
  const [grant] = await sql`delete from booking_intake.admin_grants
    where digest = ${digest} and action = ${action} and expires_at > now() returning action`;
  if (!grant) return new Response(null, { status: 403 });
  if (!token) return Response.json({ error: "MISSING_TOKEN" }, { status: 409 });
  const identity = await telegram(token, "getMe");
  if (!identity?.is_bot || identity.username?.toLowerCase() !== username.toLowerCase()) {
    return Response.json({ error: "BOT_IDENTITY_MISMATCH" }, { status: 409 });
  }
  const current = await webhookInfo(token);
  if (action === "inspect") return Response.json({ bot: identity.username, ...current });
  if (current.webhook === "foreign") return Response.json({ error: "WEBHOOK_OCCUPIED", ...current }, { status: 409 });
  await telegram(token, "setWebhook", {
    url: webhookUrl, secret_token: webhookSecret(token), allowed_updates: ["message"],
    max_connections: 1, drop_pending_updates: false,
  });
  const verified = await webhookInfo(token);
  return Response.json({ bot: identity.username, ...verified }, { status: verified.webhook === "ours" ? 200 : 502 });
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const route = new URL(request.url).pathname.match(/^\/(?:functions\/v1\/)?booking-telegram(?:\/(inspect|connect))?\/?$/);
  if (!route) return new Response(null, { status: 404 });
  const token = Deno.env.get("TEST_BOOKING_BOT_TOKEN")?.trim();
  try {
    if (route[1]) return await administer(request, route[1], token);
    const supplied = request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
    if (!token || !/^[0-9a-f]{64}$/.test(supplied) ||
      !timingSafeEqual(new TextEncoder().encode(supplied), new TextEncoder().encode(webhookSecret(token)))) {
      return new Response(null, { status: 403 });
    }
    let update;
    try { update = await request.json(); } catch { return new Response(null, { status: 400 }); }
    const message = update?.message;
    if (!Number.isSafeInteger(update?.update_id) || !Number.isSafeInteger(message?.from?.id) ||
      message.from.is_bot || message.from.id <= 0 || message.chat?.id !== message.from.id ||
      message.chat.type !== "private" || typeof message.text !== "string") return new Response(null, { status: 200 });
    const reply = await handleUpdate(sql, message, update.update_id, {pilotEnabled:true,vfsPreparationEnabled:true,testOnly:(Deno.env.get("BOOKING_PROFILE_MODE") ?? "live") !== "live"});
    if (reply) {
      await telegram(token, "sendMessage", {
        chat_id: message.chat.id, text: reply.text, reply_markup: reply.reply_markup,
      });
      await markDelivered(sql, message.from.id, update.update_id);
    }
    return new Response(null, { status: 200 });
  } catch (error) {
    if (error instanceof TelegramError) {
      // A blocked bot or deleted private chat cannot receive a retry of this reply.
      if (error.method === "sendMessage" && error.status === 403) return new Response(null, { status: 200 });
      return Response.json({ error: "TELEGRAM_REQUEST_FAILED", method: error.method, code: error.status }, { status: 502 });
    }
    return Response.json({ error: "INTAKE_STORAGE_UNAVAILABLE" }, { status: 503 });
  }
});
