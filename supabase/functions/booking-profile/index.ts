import postgres from "npm:postgres@3.4.10";
import { createProfileApi } from "../../../telegram/bots/booking/applicant/api.mjs";
import { profilePage } from "../booking-telegram/launch.mjs";
import { profileHttp } from "./http.mjs";

if (Deno.env.get("SUPABASE_URL")?.replace(/\/$/, "") !== "https://glhdadrnivtjmtpyahem.supabase.co") {
  throw new Error("This deployment requires the Europe Unlocked test project");
}
const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, {
  max: 2, prepare: false, connect_timeout: 7, idle_timeout: 15, onnotice() {},
});
let api: ReturnType<typeof createProfileApi> | undefined;
async function handle(action: string, body: unknown) {
  if (!api) {
    const [key] = await sql`select decrypted_secret from vault.decrypted_secrets
      where name='booking_profile_encryption_v1'`;
    api = createProfileApi({sql, botToken:Deno.env.get("TEST_BOOKING_BOT_TOKEN")?.trim(),
      encryptionKey:key?.decrypted_secret, hosted:{testOnly:(Deno.env.get("BOOKING_PROFILE_MODE") ?? "live") !== "live"}});
  }
  return api(action,body);
}

Deno.serve(profileHttp(new URL(profilePage).origin, handle));
