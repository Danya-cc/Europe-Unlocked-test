import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { telegramDelivery } from "../server.mjs";
import { intakeDispatcher } from "./dispatch.mjs";

// One run consumes the operator's availability feed. Only the adapter communicates with
// the visa centre. The worker does not take passwords or session cookies from Telegram.
export async function runIntake({sql, profileKey, bookingKey, operator, deliver, now}) {
  if (typeof operator?.availableSlots !== "function") throw new Error("Не подключён источник доступных слотов VFS.");
  const dispatcher = intakeDispatcher({sql, profileKey, bookingKey, operator, deliver, now});
  await dispatcher.recover();
  for (const search of await dispatcher.searches()) {
    const loadApplicants = () => dispatcher.applicants(search.requestId);
    for await (const slot of await operator.availableSlots(search, loadApplicants)) {
      const status = await dispatcher.onSlot(search.requestId, slot);
      if (status && status !== "searching") break;
    }
  }
}

async function main() {
  const env = process.env;
  const path = env.BOOKING_PROVIDER_MODULE?.trim();
  if (!path || !isAbsolute(path)) throw new Error("Укажите локальный модуль оператора VFS.");
  const operator = (await import(pathToFileURL(path).href)).default?.intake;
  if (operator?.environment !== "live" || typeof operator.availableSlots !== "function" ||
      typeof operator.prepare !== "function" || typeof operator.readConfirmation !== "function") {
    throw new Error("Подключите подготовку записи до личного подтверждения и чтение результата VFS.");
  }
  if (!env.BOOKING_DATABASE_URL || !env.BOOKING_ENCRYPTION_KEY || !env.BOOKING_INTAKE_BOT_TOKEN) {
    throw new Error("Не настроено хранилище или Telegram для заявителей.");
  }
  const sql = postgres(env.BOOKING_DATABASE_URL, {max:4, prepare:false, onnotice() {}});
  try {
    const profileKey = env.BOOKING_PROFILE_ENCRYPTION_KEY || (await sql`select decrypted_secret from vault.decrypted_secrets
      where name='booking_profile_encryption_v1'`)[0]?.decrypted_secret;
    await runIntake({sql, profileKey, bookingKey:env.BOOKING_ENCRYPTION_KEY, operator,
      deliver:(owner,bytes) => telegramDelivery({botToken:env.BOOKING_INTAKE_BOT_TOKEN, owner})(owner,bytes)});
  } finally {
    await sql.end({timeout:5});
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(() => {
    console.error("Обработка не завершена. Проверьте подключение оператора VFS, базы и бота заявителей.");
    process.exitCode = 1;
  });
}
