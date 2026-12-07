import { createServer } from "node:http";
import { VFS_LOGIN, createBookingService } from "./service.mjs";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function problem(status, message) {
  return Object.assign(new Error(message), { status });
}

function reply(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

async function readBody(req, maximum) {
  if (Number(req.headers["content-length"]) > maximum) throw problem(413, "Файл или форма слишком большие.");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maximum) throw problem(413, "Файл или форма слишком большие.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw problem(415, "Ожидается форма JSON.");
  const body = await readBody(req, 128 * 1024);
  try {
    const data = JSON.parse(body);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch { /* Invalid input is reported without echoing personal data. */ }
  throw problem(400, "Не удалось прочитать форму.");
}

const maxPdfSize = 10 * 1024 * 1024;

function revisionOf(data) {
  if (!Number.isSafeInteger(data?.revision) || data.revision < 1) throw problem(400, "Обновите версию карточки.");
  return data.revision;
}

async function readConfirmation(req) {
  const type = req.headers["content-type"] ?? "";
  if (!type.startsWith("multipart/form-data;")) throw problem(415, "Приложите исходный файл PDF.");
  const body = await readBody(req, maxPdfSize + 65536);
  let data, file;
  try {
    const form = await new Response(body, { headers: { "content-type": type } }).formData();
    data = JSON.parse(form.get("details"));
    file = form.get("document");
  } catch { throw problem(400, "Не удалось прочитать подтверждение."); }
  if (!file || typeof file.arrayBuffer !== "function" || !file.size || file.size > maxPdfSize) {
    throw problem(400, "Приложите исходный PDF размером до 10 МБ.");
  }
  return { revision: revisionOf(data), payload: {
    slot: data.slot, reference: data.reference, attested: data.attested === true, bytes: Buffer.from(await file.arrayBuffer())
  } };
}

function sameSecret(a, b) {
  const hash = value => createHash("sha256").update(value).digest();
  return typeof a === "string" && typeof b === "string" && timingSafeEqual(hash(a), hash(b));
}

export function createBookingHttpServer({ owner, webhookSecret, appUrl, botToken, consumeLaunch, service, now = Date.now, providerEnabled = false, feedConfigured = false }) {
  const sessions = new Map();
  const unauthorized = () => problem(401, "Закройте форму и откройте её снова из личного чата бота.");
  async function exchange(initData) {
    if (typeof initData !== "string" || initData.length > 16384) throw unauthorized();
    const params = new URLSearchParams(initData);
    if (new Set(params.keys()).size !== params.size) throw unauthorized();
    const claimed = params.get("hash");
    if (!/^[0-9a-f]{64}$/.test(claimed ?? "")) throw unauthorized();
    params.delete("hash");
    params.sort();
    const check = [...params].map(([k, v]) => k + "=" + v).join("\n");
    const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
    const hash = createHmac("sha256", secret).update(check).digest("hex");
    if (!sameSecret(hash, claimed)) throw unauthorized();
    const stamped = Number(params.get("auth_date")) * 1000;
    const current = now();
    if (!Number.isSafeInteger(stamped) || stamped <= 0 || stamped > current + 30000 || stamped + 300000 <= current) throw unauthorized();
    let user;
    try { user = JSON.parse(params.get("user")); } catch { throw unauthorized(); }
    const otherContext = ["chat", "receiver", "chat_type", "chat_instance", "start_param", "chat_join_request_query_id"];
    if (String(user?.id) !== owner || user.is_bot || !params.get("query_id")?.trim() ||
        otherContext.some(field => params.has(field))) throw unauthorized();
    if (!await consumeLaunch(hash, new Date(stamped + 300000).toISOString())) throw unauthorized();
    for (const [id, expiry] of sessions) if (expiry <= current) sessions.delete(id);
    const token = randomBytes(32).toString("base64url");
    sessions.set(token, current + 30 * 60000);
    return token;
  }
  return createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    try {
      const files = new Map([["/", ["index.html", "text/html"]], ["/app.js", ["app.js", "text/javascript"]], ["/style.css", ["style.css", "text/css"]]]);
      if (req.method === "GET" && files.has(req.url)) {
        const [name, type] = files.get(req.url);
        const data = await readFile(new URL("./public/" + name, import.meta.url));
        res.setHeader("content-security-policy", "default-src 'none'; script-src 'self' https://telegram.org; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors https://web.telegram.org https://*.web.telegram.org; base-uri 'none'; object-src 'none'; form-action 'none'");
        res.writeHead(200, { "content-type": type + "; charset=utf-8" });
        return res.end(data);
      }
      if (req.method === "POST" && req.url === "/telegram") {
        if (!sameSecret(req.headers["x-telegram-bot-api-secret-token"], webhookSecret)) throw problem(403, "Доступ закрыт.");
        const { message } = await readJson(req);
        if (message?.chat?.type === "private" && String(message.chat.id) === owner &&
            !message.from?.is_bot && String(message.from?.id) === owner && /^\/start(?:@[a-z\d_]+)?(?: |$)/i.test(message.text)) {
          return reply(res, 200, { method: "sendMessage", chat_id: owner, text: "Здесь можно подобрать дату подачи во Францию и получить подтверждение приёма.",
            reply_markup: { inline_keyboard: [[{ text: "Открыть мои заявки", web_app: { url: appUrl } }]] } });
        }
        return reply(res, 200, { ok: true });
      }
      if (req.method === "POST" && req.url === "/api/session") {
        return reply(res, 200, { token: await exchange((await readJson(req)).initData) });
      }
      if (req.url.startsWith("/api/")) {
        const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
        if (!(sessions.get(token) > now())) throw unauthorized();
        if (req.url === "/api/applications" && req.method === "GET") {
          return reply(res, 200, { records: await service.list(owner), providerEnabled, feedConfigured, vfsLogin: VFS_LOGIN });
        }
        if (req.url === "/api/applications" && req.method === "POST") {
          const { criteria, requestKey } = await readJson(req);
          return reply(res, 201, await service.create(owner, criteria, requestKey));
        }
        const route = /^\/api\/applications\/([a-f\d-]{36})(?:\/(stop|confirm|send|reconcile-absent))?$/i.exec(req.url);
        if (route) {
          const [, id, action] = route;
          if (!action && req.method === "GET") return reply(res, 200, await service.get(owner, id));
          if (!action && req.method === "PATCH") {
            const data = await readJson(req);
            return reply(res, 200, await service.edit(owner, id, revisionOf(data), data.criteria));
          }
          if (req.method === "POST" && action === "confirm") {
            const data = await readConfirmation(req);
            return reply(res, 200, await service.confirm(owner, id, data.revision, data.payload));
          }
          if (req.method === "POST" && action === "reconcile-absent") {
            const data = await readJson(req);
            return reply(res, 200, await service.reconcileAbsent(owner, id, revisionOf(data), { attested: data.attested === true }));
          }
          if (req.method === "POST" && (action === "stop" || action === "send")) {
            return reply(res, 200, await service[action](owner, id, revisionOf(await readJson(req))));
          }
        }
      }
      throw problem(404, "Страница не найдена.");
    } catch (error) {
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : error.status === 503 ? 503 : 500;
      const description = status >= 500 ? "Сервис временно недоступен. Обновите карточку." : error.message;
      reply(res, status, { error: description });
    }
  });
}

async function sendToOwner({botToken, owner, fetchImpl = fetch}, recipient, method, form) {
  if (String(recipient) !== owner) throw Object.assign(new Error("Получатель недоступен."), { definitelyNotSent: true });
  form.set("chat_id", owner);
  const response = await fetchImpl("https://api.telegram.org/bot" + botToken + "/" + method, {
    method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(30000)
  });
  const data = await response.json().catch(() => null);
  if (response.status >= 400 && response.status < 500 && data?.ok === false && data.error_code === response.status) {
    throw Object.assign(new Error("Telegram отклонил отправку."), { definitelyNotSent: true });
  }
  const message = data?.result;
  if (!response.ok || data?.ok !== true || message?.chat?.type !== "private" ||
      String(message.chat.id) !== owner || !Number.isSafeInteger(message.message_id)) {
    throw new Error("Telegram не подтвердил доставку.");
  }
  return message;
}

export function telegramDelivery(config) {
  return async (recipient, bytes) => {
    const form = new FormData();
    form.set("document", new Blob([bytes], { type: "application/pdf" }), "VFS-confirmation.pdf");
    const message = await sendToOwner(config, recipient, "sendDocument", form);
    if (!message.document?.file_id) throw new Error("Telegram не подтвердил доставку документа.");
  };
}

export function telegramReviewNotice(config, recipient, text) {
  const form = new FormData();
  form.set("text", text);
  return sendToOwner(config, recipient, "sendMessage", form);
}

class SetupError extends Error {}
function runtimeConfig(env) {
  function required(key) {
    const value = env[key]?.trim();
    if (!value) throw new SetupError("Заполните переменную " + key + ".");
    return value;
  }
  const owner = required("BOOKING_OWNER_ID");
  if (!/^[1-9]\d*$/.test(owner) || !Number.isSafeInteger(Number(owner))) throw new SetupError("Проверьте BOOKING_OWNER_ID.");
  const webhookSecret = required("BOOKING_WEBHOOK_SECRET");
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)) throw new SetupError("Проверьте формат BOOKING_WEBHOOK_SECRET.");
  let url;
  try { url = new URL(required("BOOKING_APP_URL")); } catch { throw new SetupError("Проверьте BOOKING_APP_URL."); }
  if (url.protocol !== "https:" || url.href !== url.origin + "/") throw new SetupError("BOOKING_APP_URL должен быть корневым HTTPS-адресом.");
  const port = Number(env.PORT || 3000);
  const interval = Number(env.BOOKING_POLL_SECONDS || 30);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new SetupError("Проверьте PORT.");
  if (!Number.isSafeInteger(interval) || interval < 1 || interval > 3600) throw new SetupError("BOOKING_POLL_SECONDS должен быть от 1 до 3600.");
  const feedOperator = env.BOOKING_FEED_OPERATOR?.trim();
  const feedCategory = env.BOOKING_FEED_CATEGORY?.trim();
  if (Boolean(feedOperator) !== Boolean(feedCategory)) throw new SetupError("Задайте обе переменные BOOKING_FEED_OPERATOR и BOOKING_FEED_CATEGORY.");
  return { owner, webhookSecret, appUrl: url.href, port, interval, host: env.BOOKING_HOST || "127.0.0.1",
    botToken: required("BOOKING_BOT_TOKEN"), databaseUrl: required("BOOKING_DATABASE_URL"), encryptionKey: required("BOOKING_ENCRYPTION_KEY"),
    providerPath: env.BOOKING_PROVIDER_MODULE?.trim(), feedOperator, feedCategory };
}

function schedule(service, owner, interval) {
  let stopping = false, timer, running;
  function next() {
    running = service.tick(owner).catch(() => {
      console.error("Не удалось выполнить проверку заявок. Проверьте доступ к базе и источнику.");
    }).finally(() => {
      if (!stopping) timer = setTimeout(next, interval * 1000);
    });
  }
  next();
  return async () => { stopping = true; clearTimeout(timer); await running; };
}

async function main() {
  const config = runtimeConfig(process.env);
  const { default: postgres } = await import("postgres");
  const { createStore } = await import("./store.mjs");
  let provider;
  if (config.providerPath) {
    if (!isAbsolute(config.providerPath)) throw new SetupError("BOOKING_PROVIDER_MODULE должен содержать абсолютный путь к локальному модулю.");
    provider = (await import(pathToFileURL(config.providerPath).href)).default;
    if (typeof provider?.book !== "function") throw new SetupError("BOOKING_PROVIDER_MODULE должен экспортировать default объект с методом book.");
  }
  const sql = postgres(config.databaseUrl, { max: 5, connect_timeout: 10, onnotice() {} });
  try {
    const store = createStore(sql, config.encryptionKey, config);
    if (typeof store.consumeLaunch !== "function") throw new SetupError("Обновите модуль приватного хранилища и примените миграцию входа.");
    await sql`select id from booking_private.applications limit 0`;
    await sql`select digest from booking_private.consumed_launches limit 0`;
    const deliver = telegramDelivery(config);
    const service = createBookingService({ store, provider, deliver });
    const server = createBookingHttpServer({ ...config, service, consumeLaunch: store.consumeLaunch,
      providerEnabled: Boolean(provider), feedConfigured: Boolean(config.feedOperator && config.feedCategory) });
    await new Promise((resolveListen, rejectListen) => {
      server.once("error", rejectListen).listen(config.port, config.host, resolveListen);
    });
    const stopScheduler = schedule(service, config.owner, config.interval);
    console.log("Личный кабинет запущен. Опрос включён.");
    let closing = false;
    async function close() {
      if (closing) return;
      closing = true;
      await Promise.all([stopScheduler(), new Promise(done => server.close(done))]);
      await sql.end({ timeout: 5 });
    }
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  } catch (error) {
    await sql.end({ timeout: 2 });
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    console.error(error instanceof SetupError ? error.message : "Не удалось запустить бот. Проверьте конфигурацию, доступ к базе, миграции и порт.");
    process.exitCode = 1;
  });
}
