import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createBookingHttpServer } from "../server.mjs";

const owner = "100001";
const appUrl = "https://booking.example.test/";
const botToken = randomBytes(32).toString("hex");
const webhookSecret = randomBytes(24).toString("hex");
const at = Date.parse("2026-12-01T06:00:00Z");

function signedLaunch(id = owner, timestamp = at, extra = {}) {
  const params = {
    auth_date: String(Math.floor(timestamp / 1000)), query_id: randomUUID(),
    user: JSON.stringify({ id: Number(id), first_name: "Тест" }), ...extra
  };
  for (const key of Object.keys(params)) if (params[key] === undefined) delete params[key];
  const data = Object.keys(params).sort().map(k => k + "=" + params[k]).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  params.hash = createHmac("sha256", secret).update(data).digest("hex");
  return new URLSearchParams(params).toString();
}

async function start(t, service = {}, options = {}) {
  const consumed = new Set();
  const server = createBookingHttpServer({
    botToken, owner, webhookSecret, appUrl, service, now: () => at,
    consumeLaunch: async digest => {
      if (consumed.has(digest)) return false;
      consumed.add(digest);
      return true;
    }, ...options
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return (path, opts = {}) => fetch("http://127.0.0.1:" + server.address().port + path, opts);
}

function json(method, data, auth) {
  return { method, headers: {
    "content-type": "application/json", ...(auth ? { authorization: "Bearer " + auth } : {})
  }, body: JSON.stringify(data) };
}

test("webhook authenticates Telegram and offers the Mini App only in the owner's own private chat", async t => {
  const get = await start(t);
  const update = { update_id: 1, message: { text: "/start", from: { id: +owner }, chat: { id: +owner, type: "private" } } };
  const send = (body, secret) => {
    const opts = json("POST", body);
    if (secret) opts.headers["x-telegram-bot-api-secret-token"] = secret;
    return get("/telegram", opts);
  };
  assert.equal((await send(update)).status, 403);
  assert.equal((await send(update, signedLaunch())).status, 403);
  for (const change of [{ chat: { id: +owner, type: "group" } }, { from: { id: 100002 } }, { chat: { id: 100002, type: "private" } }]) {
    const res = await send({ ...update, message: { ...update.message, ...change } }, webhookSecret);
    assert.equal(res.status, 200);
    assert.doesNotMatch(await res.text(), /sendMessage|web_app/);
  }
  const res = await send(update, webhookSecret);
  assert.equal(res.status, 200);
  const reply = await res.json();
  assert.equal(reply.method, "sendMessage");
  assert.equal(String(reply.chat_id), owner);
  assert.equal(reply.reply_markup.inline_keyboard[0][0].web_app.url, appUrl);
});

test("signed launch exchanges once for a reusable, expiring owner session", async t => {
  let clock = at;
  const get = await start(t, { list: async id => { assert.equal(id, owner); return []; } }, { now: () => clock });
  const exchange = initData => get("/api/session", json("POST", { initData }));
  const latest = signedLaunch();
  for (const data of [webhookSecret, signedLaunch("100002"), signedLaunch(owner, at - 301000),
    signedLaunch(owner, at + 60000), signedLaunch(owner, at, { chat_type: "group" }),
    latest + "&user=extra", latest.replace("query_id=", "query_id=modified")]) {
    assert.equal((await exchange(data)).status, 401);
  }
  const valid = await exchange(latest);
  assert.equal(valid.status, 200);
  const { token } = await valid.json();
  assert.ok(token.length >= 32);
  assert.equal((await exchange(latest)).status, 401);
  const list = key => get("/api/applications", { headers: { authorization: "Bearer " + key } });
  assert.equal((await list(webhookSecret)).status, 401);
  assert.equal((await list(latest)).status, 401);
  for (let i = 0; i < 2; i++) {
    const res = await list(token);
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.deepEqual(payload.records, []);
    assert.equal(payload.providerEnabled, false);
    assert.equal(payload.feedConfigured, false);
  }
  clock += 31 * 60000;
  assert.equal((await list(token)).status, 401);
});

test("owner launch requires the signed inline-button query ID and rejects direct, join and attachment contexts", async t => {
  const get = await start(t);
  for (const context of [
    { query_id: undefined }, { query_id: " " }, { chat_type: "private", query_id: undefined }, { chat_type: "sender" },
    { chat_instance: "123" }, { chat: JSON.stringify({ type: "private", id: +owner }) },
    { receiver: JSON.stringify({ id: 100002 }) }, { start_param: "sample" }, { chat_join_request_query_id: "sample" }
  ]) {
    const res = await get("/api/session", json("POST", { initData: signedLaunch(owner, at, context) }));
    assert.equal(res.status, 401, JSON.stringify(context));
  }
  const normal = await get("/api/session", json("POST", { initData: signedLaunch() }));
  assert.equal(normal.status, 200);
});

test("application mutations bind the owner and revision, preserve the uploaded PDF, and ignore foreign recipients", async t => {
  const calls = [];
  const service = Object.fromEntries(["create", "get", "edit", "stop", "confirm", "send", "reconcileAbsent"].map(name => [name, async (...args) => {
    calls.push([name, ...args]);
    return { status: name === "confirm" ? "delivered" : "searching" };
  }]));
  const get = await start(t, service);
  const { token } = await (await get("/api/session", json("POST", { initData: signedLaunch() }))).json();
  const criteria = { cities: ["ekb"], mode: "review" };
  const id = randomUUID();
  const key = randomUUID();
  const extra = { owner: "100002", chat_id: -100001, provider: "https://example.test" };
  assert.equal((await get("/api/applications", json("POST", { ...extra, criteria, requestKey: key }, token))).status, 201);
  const path = "/api/applications/" + id;
  assert.equal((await get(path, { headers: { authorization: "Bearer " + token } })).status, 200);
  assert.equal((await get(path, json("PATCH", { ...extra, criteria, revision: 2 }, token))).status, 200);
  assert.equal((await get(path + "/stop", json("POST", { ...extra, revision: 3 }, token))).status, 200);
  const bytes = Buffer.from("%PDF-1.7\nfictional document\n%%EOF");
  const metadata = { ...extra, revision: 4, reference: "EXAMPLE", attested: true, slot: { city: "ekb", date: "2027-01-12", time: "10:00", category: "tourism-standard", places: 2 } };
  const form = new FormData();
  form.set("details", JSON.stringify(metadata));
  form.set("document", new Blob([bytes], { type: "application/pdf" }), "test.pdf");
  assert.equal((await get(path + "/confirm", { method: "POST", headers: { authorization: "Bearer " + token }, body: form })).status, 200);
  assert.equal((await get(path + "/send", json("POST", { ...extra, revision: 5 }, token))).status, 200);
  assert.equal((await get(path + "/send", json("POST", { revision: "5" }, token))).status, 400);
  assert.equal((await get(path + "/reconcile-absent", json("POST", { ...extra, revision: 6, attested: true }, token))).status, 200);
  assert.deepEqual(calls, [
    ["create", owner, criteria, key], ["get", owner, id], ["edit", owner, id, 2, criteria], ["stop", owner, id, 3],
    ["confirm", owner, id, 4, { reference: metadata.reference, attested: true, slot: metadata.slot, bytes }],
    ["send", owner, id, 5], ["reconcileAbsent", owner, id, 6, { attested: true }]
  ]);
});

test("sendDocument uploads the original bytes only to the configured owner and classifies delivery failures", async () => {
  const { telegramDelivery } = await import("../server.mjs");
  const input = Buffer.from("%PDF-1.7\nExample\n%%EOF");
  const calls = [];
  let response = () => Response.json({ ok: true, result: { chat: { type: "private", id: +owner }, message_id: 1, document: { file_id: "test-file" } } });
  const deliver = telegramDelivery({ botToken, owner, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return response();
  } });
  await assert.rejects(() => deliver("100002", input));
  assert.equal(calls.length, 0);
  await deliver(owner, input);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith("/sendDocument"));
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[0].options.body.get("chat_id"), owner);
  const pdf = calls[0].options.body.get("document");
  assert.equal(pdf.type, "application/pdf");
  assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), input);
  response = () => Response.json({ ok: false, error_code: 403 }, { status: 403 });
  await assert.rejects(() => deliver(owner, input), err => err.definitelyNotSent === true);
  response = () => Response.json({ ok: false, error_code: 500 }, { status: 500 });
  await assert.rejects(() => deliver(owner, input), err => !err.definitelyNotSent);
  response = () => Response.json({ ok: true, result: { chat: { type: "channel", id: +owner }, document: {} } });
  await assert.rejects(() => deliver(owner, input), err => !err.definitelyNotSent);
});

test("the review alert goes to the applicant's private chat as a message", async () => {
  const {telegramReviewNotice} = await import("../server.mjs");
  const calls = [];
  const config = {owner,botToken,fetchImpl:async (url,options) => {
    calls.push({url,body:options.body});
    return Response.json({ok:true,result:{chat:{type:"private",id:+owner},message_id:9}});
  }};
  await assert.rejects(telegramReviewNotice(config,"100002","sample"));
  assert.equal(calls.length,0);
  await telegramReviewNotice(config,owner,"Проверьте итоговую страницу VFS.");
  assert.equal(calls.length,1);
  assert.ok(calls[0].url.endsWith("/sendMessage"));
  assert.equal(calls[0].body.get("chat_id"),owner);
  assert.equal(calls[0].body.get("text"),"Проверьте итоговую страницу VFS.");
  assert.equal(calls[0].body.has("document"),false);
});

test("public entry serves the private workspace shell, official guidance and immutable asset allowlist", async t => {
  const get = await start(t);
  const page = await get("/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  assert.match(page.headers.get("content-security-policy"), /object-src 'none'/);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const html = await page.text();
  for (const phrase of ["Мои заявки", "Новая заявка", "Требуют внимания", "France-Visas", "Екатеринбург", "telegram-web-app.js"]) {
    assert.ok(html.includes(phrase), phrase);
  }
  for (const path of ["/app.js", "/style.css"]) assert.equal((await get(path)).status, 200);
  for (const path of ["/.env", "/server.mjs", "/tests/http.test.mjs"]) assert.equal((await get(path)).status, 404);
});

test("signed owner can save a group, attach a readable appointment PDF, and receive its identical bytes", async t => {
  const { temporaryPostgres } = await import("./store-postgres.mjs");
  const { createStore } = await import("../store.mjs");
  const { createBookingService } = await import("../service.mjs");
  const { telegramDelivery } = await import("../server.mjs");
  const { PDFDocument } = await import("pdf-lib");
  const db = await temporaryPostgres();
  t.after(db.close);
  const store = createStore(db.sql, randomBytes(32).toString("base64"));
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("FICTIONAL BOOKING - integration test");
  const bytes = Buffer.from(await pdf.save());
  let deliveries = 0;
  const deliver = telegramDelivery({ owner, botToken, fetchImpl: async (_url, options) => {
    deliveries++;
    assert.equal(options.body.get("chat_id"), owner);
    const file = options.body.get("document");
    const received = Buffer.from(await file.arrayBuffer());
    assert.deepEqual(received, bytes);
    assert.equal((await PDFDocument.load(received)).getPageCount(), 1);
    return Response.json({ ok: true, result: { chat: { type: "private", id: Number(owner) }, message_id: 1, document: { file_id: "local" } } });
  } });
  const service = createBookingService({ store, deliver });
  const get = await start(t, service, { now: Date.now, consumeLaunch: store.consumeLaunch });
  const launch = signedLaunch(owner, Date.now());
  const session = await get("/api/session", json("POST", { initData: launch }));
  assert.equal(session.status, 200);
  const { token } = await session.json();
  assert.equal((await get("/api/session", json("POST", { initData: launch }))).status, 401);
  const visit = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const criteria = { cities: ["ekb"], dateFrom: visit, dateTo: visit, timeFrom: "09:00", timeTo: "18:00",
    mode: "review", weekdays: [1,2,3,4,5,6,7], excludedDates: [], email: "test@example.test",
    applicants: ["A", "B"].map((a, i) => ({ firstName: "Sample", lastName: a, passport: "EXAMPLE" + i, birthDate: "1995-05-01" })) };
  const submitted = await get("/api/applications", json("POST", { criteria, requestKey: randomUUID() }, token));
  assert.equal(submitted.status, 201);
  const saved = await submitted.json();
  assert.equal(saved.status, "searching");
  const results = await service.tick(owner);
  const latest = results.find(r => r.id === saved.id);
  assert.equal(latest.status, "searching");
  assert.match(latest.note, /данных/);
  const form = new FormData();
  form.set("details", JSON.stringify({ revision: latest.revision, attested: true, reference: "TEST-ONLY",
    slot: { city: "ekb", date: visit, time: "10:00", places: 2, category: "tourism-standard" } }));
  form.set("document", new Blob([bytes], { type: "application/pdf" }), "test.pdf");
  const res = await get("/api/applications/" + saved.id + "/confirm", { method: "POST", headers: { authorization: "Bearer " + token }, body: form });
  assert.equal(res.status, 200);
  const record = await res.json();
  assert.equal(record.status, "delivered");
  assert.equal(deliveries, 1);
  assert.deepEqual(await store.readDocument(owner, saved.id), bytes);
});
