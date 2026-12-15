import postgres from "npm:postgres@3.4.7";
import { handle } from "./webhook.mjs";

const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, {
  max: 1, prepare: false, idle_timeout: 10, connect_timeout: 8,
});
const config = {
  token: Deno.env.get("TEST_POSTING_BOT_TOKEN"),
  deepseek: Deno.env.get("TEST_DEEPSEEK_API_KEY"),
  url: Deno.env.get("SUPABASE_URL") + "/functions/v1/kira-editor",
};
const testChannel = Deno.env.get("TEST_POSTING_CHANNEL")?.toLowerCase();
const configured = config.token && testChannel && /^@[a-z0-9_]{5,32}$/.test(testChannel)
  && testChannel !== "@europe_unl0cked";
Deno.serve(req => configured ? handle(req, db, config) : new Response(null, {status: 403}));
