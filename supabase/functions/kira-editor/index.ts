import postgres from "npm:postgres@3.4.7";
import { handle } from "./webhook.mjs";

const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, {
  max: 1, prepare: false, idle_timeout: 10, connect_timeout: 8,
});
const config = {
  token: Deno.env.get("Europe_Unlocked_posting_bot"),
  deepseek: Deno.env.get("DEEPSEEK_API_KEY"),
  url: Deno.env.get("SUPABASE_URL") + "/functions/v1/kira-editor",
};
Deno.serve(req => handle(req, db, config));
