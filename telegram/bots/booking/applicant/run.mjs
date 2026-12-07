import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { cities } from "../../../../supabase/functions/booking-telegram/cities.mjs";
import { telegramDelivery, telegramReviewNotice } from "../server.mjs";
import { intakeDispatcher } from "./dispatch.mjs";
import { consumeCalendar } from "./calendar.mjs";

export async function runIntake(options) {
  const dispatcher = intakeDispatcher(options);
  await dispatcher.processSignals();
  await dispatcher.recover();
}

export async function watchIntake(options, signal) {
  if (signal.aborted) return;
  const dispatcher = intakeDispatcher(options);
  let dirty = true, wake, nextRecovery = 0;
  const changed = () => { dirty = true; wake?.(); };
  const subscription = await options.sql.listen("booking_france_changed", changed, changed);
  signal.addEventListener("abort", changed);
  try {
    while (!signal.aborted) {
      if (!dirty && Date.now() < nextRecovery) {
        await new Promise(resolve => {
          const timer = setTimeout(resolve, nextRecovery - Date.now());
          wake = () => { clearTimeout(timer); resolve(); };
        });
        wake = null;
      }
      if (signal.aborted) break;
      dirty = false;
      await dispatcher.processSignals();
      if (Date.now() >= nextRecovery) {
        await dispatcher.recover();
        nextRecovery = Date.now() + 60000;
      }
    }
  } finally {
    signal.removeEventListener("abort", changed);
    await subscription.unlisten();
  }
}

async function main() {
  const env = process.env;
  const path = env.BOOKING_PROVIDER_MODULE?.trim();
  if (!path || !isAbsolute(path)) throw new Error("Укажите локальный модуль оператора VFS.");
  const integration = (await import(pathToFileURL(path).href)).default;
  const operator = integration?.intake;
  if (operator?.environment !== "live" || typeof operator.prepare !== "function" || typeof operator.readConfirmation !== "function") {
    throw new Error("Подключите подготовку записи до личного подтверждения и чтение результата VFS.");
  }
  if (!env.BOOKING_DATABASE_URL || !env.BOOKING_ENCRYPTION_KEY || !env.BOOKING_INTAKE_BOT_TOKEN) {
    throw new Error("Не настроено хранилище или Telegram для заявителей.");
  }
  const sql = postgres(env.BOOKING_DATABASE_URL, {max:4, prepare:false, onnotice() {}});
  try {
    const profileKey = env.BOOKING_PROFILE_ENCRYPTION_KEY || (await sql`select decrypted_secret from vault.decrypted_secrets
      where name='booking_profile_encryption_v1'`)[0]?.decrypted_secret;
    const botToken = env.BOOKING_INTAKE_BOT_TOKEN;
    const options = {sql, profileKey, bookingKey:env.BOOKING_ENCRYPTION_KEY, operator,
      deliver:(owner,bytes) => telegramDelivery({botToken,owner})(owner,bytes),
      notifyReview:(owner,{requestId,city,date,time}) => telegramReviewNotice({botToken,owner}, owner,
        `Заявка №${requestId}. ${cities[city].name}, ${date.split("-").reverse().join(".")} в ${time} по местному времени. Откройте вкладку VFS с итоговой страницей, проверьте данные и лично нажмите последнюю кнопку для записи.`),
    };
    if (process.argv[2] === "--watch") {
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      const tasks = [watchIntake(options, controller.signal)];
      if (integration.calendar) tasks.push(consumeCalendar({sql,calendar:integration.calendar,environment:operator.environment,signal:controller.signal}).then(() => {
        if (!controller.signal.aborted) throw new Error("Источник закрыл поток наблюдений VFS.");
      }));
      try { await Promise.all(tasks); }
      finally {
        controller.abort();
        await Promise.allSettled(tasks);
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
    } else {
      await runIntake(options);
    }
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
