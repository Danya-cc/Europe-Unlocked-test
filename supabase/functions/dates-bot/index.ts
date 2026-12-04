import postgres from "npm:postgres@3.4.7";
import { createHash } from "node:crypto";
import { handleChecks } from "./checks.mjs";
import { collectMoscow } from "./leaf.mjs";
import { deliverMoscow } from "./vms-delivery.mjs";
import { compareFrance } from "./france-audit.mjs";
import { datesBotName, handleScreenshots } from "./screenshots.mjs";

const BOT_ENABLED = true;
const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, {max: 1, prepare: false});
const checkText = "Проверка связи. Бот Europe Unlocked подключён к теме „Свободные даты на визу“.";

async function telegram(token: string, method: string, params: Record<string, unknown> | FormData = {}) {
  const multipart = params instanceof FormData;
  const response = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST", headers: multipart ? undefined : {"Content-Type": "application/json"},
    body: multipart ? params : JSON.stringify(params), signal: AbortSignal.timeout(multipart ? 25000 : 12000),
  });
  const data = await response.json();
  if (!data.ok) throw new Error(method + ": " + data.description);
  return data.result;
}

function tokenFor(username: string) {
  const aliases = ["TELEGRAM_DATES_BOT_TOKEN", username, username + "_TOKEN"];
  const names = Object.keys(Deno.env.toObject());
  const name = aliases.map(alias => names.find(n => n.toLowerCase() === alias.toLowerCase())).find(Boolean);
  return name ? Deno.env.get(name)?.trim() : undefined;
}

Deno.serve(async req => {
  if (!BOT_ENABLED) return Response.json({status: "disabled"});
  if (req.method !== "POST") return new Response(null, {status: 405});
  const path = new URL(req.url).pathname;
  if (path.endsWith("/telegram") || path.endsWith("/telegram/setup")) {
    return handleScreenshots(req, db, tokenFor(datesBotName), telegram,
      Deno.env.get("SUPABASE_URL") + "/functions/v1/dates-bot/telegram");
  }
  if (path.endsWith("/sources/collect")) {
    const ticket = req.headers.get("X-Dates-Ticket") ?? "";
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ticket)) return new Response(null,{status:403});
    const [grant] = await db`update posting.dates_poll_ticket set ticket=null
      where singleton and ticket=${ticket}::uuid and expires_at>now() returning singleton`;
    if (!grant) return new Response(null,{status:403});
    const checkedAt = new Date();
    const reports = await collectMoscow();
    await db.begin(async tx => {
      for (const report of reports) {
        await tx`insert into posting.dates_source_previews(provider,checked_at,status,drafts,detail,category_statuses)
          values(${report.provider},${checkedAt},${report.status},${tx.json(report.drafts)},${report.detail ?? null},${tx.json(report.categoryStatuses ?? {})})
          on conflict(provider) do update set checked_at=excluded.checked_at,status=excluded.status,
          drafts=excluded.drafts,detail=excluded.detail,category_statuses=excluded.category_statuses where posting.dates_source_previews.checked_at < excluded.checked_at`;
      }
    });
    await deliverMoscow(db, checkedAt, tokenFor, telegram);
    try {
      await compareFrance(db, reports.find(r=>r.provider === "vfs")?.drafts ?? [], checkedAt);
    } catch (error) {
      console.error("France draft comparison:", error instanceof Error ? error.message : "failed");
    }
    return Response.json({sources:reports.map(r=>({provider:r.provider,status:r.status,drafts:r.drafts.length}))});
  }
  if (path.endsWith("/cards/preview") || path.endsWith("/cards/prepare")) {
    return handleChecks(req, db, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), path.endsWith("/preview"));
  }
  const nonce = req.headers.get("X-Setup-Nonce") ?? "";
  if (!/^[a-f0-9]{64}$/.test(nonce)) return new Response(null, {status: 403});
  const digest = createHash("sha256").update(nonce).digest("hex");
  const [dest] = await db`update posting.dates_destination set setup_digest=null, setup_until=null
    where singleton and setup_digest=${digest} and setup_until>now() and test_message_id is null
    returning chat_id, topic_id, bot_username`;
  if (!dest) return new Response(null, {status: 403});
  const names = Object.keys(Deno.env.toObject()).filter(name => /date|дат/i.test(name));
  const token = tokenFor(dest.bot_username);
  if (!token) return Response.json({error:"MISSING_TOKEN", names: names.filter(n => /^[a-z0-9_]{1,64}$/i.test(n))}, {status: 409});
  try {
    const me = await telegram(token, "getMe");
    if (!me.is_bot || me.username?.toLowerCase() !== dest.bot_username.toLowerCase())
      return Response.json({error:"WRONG_BOT"}, {status:409});
    const chat = await telegram(token, "getChat", {chat_id: dest.chat_id});
    const member = await telegram(token, "getChatMember", {chat_id: dest.chat_id, user_id: me.id});
    if (!chat.is_forum || String(chat.id) !== String(dest.chat_id) || !["administrator","creator","member"].includes(member.status))
      return Response.json({error:"WRONG_GROUP_OR_MEMBERSHIP"}, {status:409});
    const sent = await telegram(token, "sendMessage", {chat_id:dest.chat_id, message_thread_id:dest.topic_id, text:checkText});
    if (String(sent.chat.id) !== String(dest.chat_id) || sent.message_thread_id !== dest.topic_id || !sent.is_topic_message)
      return Response.json({error:"UNEXPECTED_RECEIPT", message_id:sent.message_id}, {status:409});
    await db`update posting.dates_destination set test_message_id=${sent.message_id} where singleton`;
    return Response.json({bot:me.username, group:chat.title, role:member.status, topic:sent.message_thread_id, message:sent.message_id});
  } catch (error) {
    const reason = error instanceof Error && /^(getMe|getChat|getChatMember|sendMessage): /.test(error.message) ? error.message : "SERVICE_ERROR";
    return Response.json({error:reason}, {status:502});
  }
});
