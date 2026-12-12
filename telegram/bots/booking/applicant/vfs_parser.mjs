import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { consumeCalendar } from "./calendar.mjs";
import { importCalendar } from "./calendar-export.mjs";
export { importCalendar } from "./calendar-export.mjs";
import { isMain, logFailure, openBrowser } from "./worker_runtime.mjs";

// Browser example for a local test calendar. No account state enters this context.
export async function readDemoCalendar(address, { timeout = 15_000 } = {}) {
  const origin = new URL(address);
  if (origin.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(origin.hostname) || origin.username || origin.password) {
    throw new TypeError("Для браузерного примера нужен локальный HTTP-стенд.");
  }
  const endpoint = new URL("/calendar-demo.json", origin).href;
  const browser = await openBrowser({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", route => new URL(route.request().url()).origin === origin.origin ? route.continue() : route.abort());
    const page = await context.newPage();
    let timer, onResponse;
    const calendar = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Нет ответа календаря.")), timeout);
      onResponse = async response => {
        if (response.url() !== endpoint || response.request().method() !== "GET") return;
        page.off("response", onResponse);
        try {
          if (!response.ok() || !/^application\/json\b/i.test(response.headers()["content-type"] || "")) {
            throw Object.assign(new Error("Календарь недоступен."), { code: "HTTP_" + response.status() });
          }
          resolve(await response.json());
        } catch (error) { reject(error); }
      };
      page.on("response", onResponse);
    });
    try {
      const [data] = await Promise.all([calendar, page.goto(origin.href, { waitUntil: "domcontentloaded", timeout })]);
      return data;
    } finally {
      clearTimeout(timer);
      page.off("response", onResponse);
    }
  } finally {
    await browser.close();
  }
}

// Refuse to run with the intake DSN even if it was copied into the calendar configuration.
export async function checkPublisherAccess(sql) {
  const [access] = await sql`select
    pg_has_role(current_user,'booking_calendar_publisher','USAGE') as publisher,
    exists (select 1 from pg_namespace where nspname in ('booking_intake','booking_private','applicant_intake')
      and has_schema_privilege(current_user,oid,'USAGE')) as private_access`;
  if (!access.publisher || access.private_access) {
    throw Object.assign(new Error("Для календаря нужен отдельный пользователь базы."), { code: "CALENDAR_ROLE_REQUIRED" });
  }
}

export async function watchCalendar({ sql, calendar, environment, signal, now }) {
  await consumeCalendar({ sql, calendar, environment, signal, now });
  if (!signal.aborted) throw Object.assign(new Error("Источник закрыл поток календаря."), { code: "CALENDAR_STREAM_CLOSED" });
}

async function main([source, location, ...flags]) {
  const live = flags.length === 1 && flags[0] === "--live";
  if (!location || location.startsWith("--") || !["--file", "--demo", "--watch"].includes(source) ||
      (flags.length && (!live || source === "--demo"))) {
    throw Object.assign(new Error("Аргументы календаря."), { code: "INVALID_ARGUMENTS" });
  }
  const connection = process.env.VFS_CALENDAR_DATABASE_URL;
  if (!connection) throw Object.assign(new Error("Нет подключения календаря."), { code: "CALENDAR_DATABASE_URL_MISSING" });
  const environment = live ? "live" : "sandbox";
  const sql = postgres(connection, { max: 1, prepare: false, onnotice() {} });
  try {
    await checkPublisherAccess(sql);
    if (source === "--watch") {
      const { default: provider } = await import(pathToFileURL(resolve(location)).href);
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      try {
        await watchCalendar({ sql, calendar: provider.calendar ?? provider, environment, signal: controller.signal });
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
      return;
    }
    const data = source === "--file" ? JSON.parse(await readFile(location, "utf8")) : await readDemoCalendar(location);
    const changed = await importCalendar(sql, data, environment);
    console.info("Изменений в календаре: %d", changed);
  } finally { await sql.end({ timeout: 5 }); }
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    logFailure("Импорт календаря не завершён. Проверьте источник и подключение к базе.", error);
    process.exitCode = 1;
  });
}
