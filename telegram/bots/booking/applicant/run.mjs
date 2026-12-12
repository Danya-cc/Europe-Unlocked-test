import { isAbsolute, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import postgres from "postgres";
import { cities } from "../../../../supabase/functions/booking-telegram/cities.mjs";
import { telegramDelivery, telegramReviewNotice } from "../telegram.mjs";
import { intakeDispatcher } from "./dispatch.mjs";
import { logFailure } from "./worker_runtime.mjs";
import { watchPrepareQueue } from "./prepare-queue.mjs";

export async function runIntake(options) {
  const dispatcher = intakeDispatcher(options);
  try {
    await dispatcher.processSignals();
  } finally {
    await dispatcher.recover();
  }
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
      try {
        await dispatcher.processSignals();
        if (options.scanCalendar && !signal.aborted) await dispatcher.checkNextRequest();
      } catch (error) {
        logFailure("Проверка совпадений не завершена.", error);
      }
      if (Date.now() >= nextRecovery) {
        try {
          await dispatcher.recover();
        } catch (error) {
          logFailure("Проверка ожидающих заявок не завершена.", error);
        }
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
  const preparationQueue = process.argv[2] === "--prepare-queue";
  const pilotMode = preparationQueue && process.argv.includes("--pilot");
  const directVisit = process.argv[2] === "--visit";
  const [requestId, city] = process.argv.slice(4);
  if (directVisit && (process.argv.length !== 6 || !/^[1-9]\d*$/.test(requestId) || !Object.hasOwn(cities, city))) {
    throw new Error("Укажите номер готовой заявки и код города приёма.");
  }
  const builtInVfs = process.argv.includes("--vfs");
  if (builtInVfs && !pilotMode) {
    throw Object.assign(new Error("Встроенный оператор VFS доступен только в пробном режиме."), {code:"VFS_PILOT_REQUIRED"});
  }
  const path = builtInVfs
    ? fileURLToPath(new URL("./vfs_filler.mjs", import.meta.url)) : env.BOOKING_PROVIDER_MODULE?.trim();
  if (!path || !isAbsolute(path)) throw new Error("Укажите локальный модуль оператора VFS.");
  const integration = (await import(pathToFileURL(path).href)).default;
  const operator = integration?.intake;
  if (operator?.environment !== "live" || typeof operator.prepare !== "function" || typeof operator.readConfirmation !== "function") {
    throw new Error("Подключите подготовку записи до личного подтверждения и чтение результата VFS.");
  }
  if (preparationQueue && typeof operator.inspectVisitWithLogin !== "function") {
    throw Object.assign(new Error("Для очереди подготовки нужен встроенный оператор."), {code:"VFS_OPERATOR_REQUIRED"});
  }
  if (preparationQueue && !pilotMode && !/^[1-9]\d*$/.test(env.BOOKING_OWNER_ID || "")) {
    throw Object.assign(new Error("Укажите BOOKING_OWNER_ID."), {code:"BOOKING_OWNER_ID_REQUIRED"});
  }
  if (!env.BOOKING_DATABASE_URL || (!pilotMode && !env.BOOKING_ENCRYPTION_KEY) || !env.BOOKING_INTAKE_BOT_TOKEN) {
    throw Object.assign(new Error("Не настроено хранилище или Telegram для заявителей."), {code:"BOOKING_SETTINGS_REQUIRED"});
  }
  const ssl = pilotMode ? {rejectUnauthorized:true, ca:await readFile(env.VFS_PILOT_CA_FILE,"utf8")} : undefined;
  const connect = options => postgres(env.BOOKING_DATABASE_URL, {
    prepare:false, ssl, connect_timeout:8, onnotice() {}, ...options,
  });
  const sql = connect(preparationQueue ? {max:2, idle_timeout:30} : {max:3});
  let accountSession;
  let closing;
  const closeOperator = () => closing ??= Promise.resolve().then(() => operator.close?.())
    .catch(error => logFailure("Не удалось штатно закрыть кабинет VFS.", error));
  try {
    if (operator.singleAccount && !preparationQueue) {
      if ((!directVisit && process.argv[2] !== "--watch") || !/^[1-9]\d*$/.test(env.BOOKING_OWNER_ID || "")) {
        throw new Error("Для режима одного кабинета нужны intake:watch и BOOKING_OWNER_ID.");
      }
      accountSession = await sql.reserve();
      const [lock] = await accountSession`select pg_try_advisory_lock(821706, 1) as acquired`;
      if (!lock.acquired) {
        console.info("Владелец уже работает с VFS в другом процессе.");
        return;
      }
      await operator.checkSetup?.();
    }
    const [pilot] = pilotMode ? await sql`select * from booking_intake.read_vfs_pilot_config()` : [];
    if (pilotMode) {
      if (!pilot?.profile_key || !pilot?.booking_key || !/^[1-9]\d*$/.test(pilot.owner_id)) {
        throw Object.assign(new Error("Пробный доступ не настроен."),{code:"VFS_PILOT_CONFIG_REQUIRED"});
      }
      env.BOOKING_OWNER_ID = pilot.owner_id;
      if (process.argv.includes("--check-only")) {
        console.info("Подключение пробного обработчика проверено.");
        return;
      }
      console.info("Пробный обработчик подключён. Ожидаю команду /vfs_prepare.");
    }
    const profileKey = pilot?.profile_key || env.BOOKING_PROFILE_ENCRYPTION_KEY || (await sql`select decrypted_secret from vault.decrypted_secrets
      where name='booking_profile_encryption_v1'`)[0]?.decrypted_secret;
    const botToken = env.BOOKING_INTAKE_BOT_TOKEN;
    const options = {sql, profileKey, bookingKey:pilot?.booking_key ?? env.BOOKING_ENCRYPTION_KEY, operator,
      scanCalendar:process.argv.includes("--scan-calendar") && !directVisit,
      deliver:(owner,bytes) => telegramDelivery({botToken,owner})(owner,bytes),
      notifyReview:operator.notifyReview ?? ((owner,{requestId,city,date,time}) => telegramReviewNotice({botToken,owner}, owner,
        `Заявка №${requestId}. ${cities[city].name}, ${date.split("-").reverse().join(".")} в ${time} по местному времени. Откройте вкладку VFS с итоговой страницей, проверьте данные и лично нажмите последнюю кнопку для записи.`)),
    };
    if (preparationQueue || directVisit || process.argv[2] === "--watch") {
      const controller = new AbortController();
      const stop = () => { controller.abort(); void closeOperator(); };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      if (integration.calendar) console.info("Поток календаря запускается отдельно через vfs:calendar -- --watch <модуль> --live.");
      try {
        if (preparationQueue) {
          await watchPrepareQueue({...options, openAccount:connect}, env.BOOKING_OWNER_ID, controller.signal);
        } else if (directVisit) {
          const status = await intakeDispatcher(options).inspectRequest(requestId, city);
          if (status === "needs_action" || status === "uncertain") {
            console.info(status === "needs_action" ? "Итоговый экран готов к личной проверке." : "Результат требует проверки владельцем.");
            await operator.waitForOwner?.();
          } else {
            console.info(status === "ineligible" ? "Нет подходящей готовой рабочей заявки." : "Подходящий визит не подготовлен.");
          }
        } else {
          await watchIntake(options, controller.signal);
        }
      }
      finally {
        controller.abort();
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
    } else {
      await runIntake(options);
    }
  } finally {
    await closeOperator();
    accountSession?.release();
    await sql.end({timeout:5});
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    logFailure("Обработка не завершена. Проверьте аргументы, доступ к VFS, подключение базы и Telegram.",error);
    process.exitCode = 1;
  });
}
