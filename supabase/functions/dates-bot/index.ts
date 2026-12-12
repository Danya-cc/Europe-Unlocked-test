import postgres from "npm:postgres@3.4.7";
import { collectFranceFeeds } from "./france-monitor.js";

const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, {max: 1, prepare: false});

async function telegram(token: string, method: string, params: Record<string, unknown> = {}) {
  const response = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(12000),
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
  if (!new URL(req.url).pathname.endsWith("/sources/collect")) {
    return new Response(null, {status: 404});
  }
  if (req.method !== "POST") return new Response(null, {status: 405});
  const ticket = req.headers.get("X-Dates-Ticket") ?? "";
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ticket)) {
    return new Response(null, {status: 403});
  }
  const [grant] = await db`update dates_bot.poll_ticket set ticket=null
    where singleton and ticket=${ticket}::uuid and expires_at>now() returning singleton`;
  if (!grant) return new Response(null, {status: 403});
  return Response.json(await collectFranceFeeds(db, tokenFor, telegram));
});
