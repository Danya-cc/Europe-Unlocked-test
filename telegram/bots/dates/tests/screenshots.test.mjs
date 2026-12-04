import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createRequire } from "node:module";
const testEnv = {PAGE_URL: "https://example.test/", OCR_SPACE_API_KEY: "unit-test-only"};
globalThis.Deno = {env: {get: name => testEnv[name]}};
const {handleScreenshots, screenshotCommand, processScreenshot} = await import("../../../../supabase/functions/dates-bot/screenshots.js");
const {captureVisaMetric, visaMetricPage} = await import("../../../../supabase/functions/dates-bot/page.js");
const {PNG} = createRequire(new URL("../../../../supabase/functions/dates-bot/package.json", import.meta.url))("pngjs");

function pageFixture(height = 1200, width = 900) {
  const source = new PNG({width, height});
  for (let y = 0; y < height; y++) {
    const start = y * source.width * 4;
    source.data.fill(Buffer.from([y % 251, 130, 133, 255]), start, start + source.width * 4);
  }
  return source;
}
const page = pageFixture();
const png = PNG.sync.write(page);
const asset = "https://iad.microlink.io/sample.png";
const update = (id, text = "/germany", from = 42) => ({update_id: id + 900,
  message: {message_id: id, text, from: {id: from}, chat: {type: "private", id: from}}});

function renderer(bytes = png) {
  return async (url, options) => {
    assert.equal(options?.method ?? "GET", "GET");
    assert.equal(options?.body, undefined);
    if (url.href === asset) return new Response(bytes, {headers: {"Content-Type": "image/png"}});
    assert.equal(url.origin, "https://api.microlink.io");
    assert.equal(url.searchParams.get("force"), "true");
    assert.equal(url.searchParams.get("url"), visaMetricPage);
    assert.equal(url.searchParams.get("screenshot.fullPage"), "true");
    assert.equal(url.searchParams.get("screenshot.element"), null);
    assert.equal(url.searchParams.get("styles"), null);
    return Response.json({status: "success", data: {url: visaMetricPage,
      screenshot: {type: "png", size: bytes.length, width: 900, height: 950, url: asset}}});
  };
}

test("the bottom 40% crop loses its lowest 75% and preserves every retained pixel", async () => {
  const source = pageFixture(1673, 920);
  source.data.writeUInt32BE(0xff00ffff, (1100 * source.width + 220) * 4);
  source.data.writeUInt32BE(0xff00ffff, (1150 * source.width + 404) * 4);
  const result = await captureVisaMetric(renderer(PNG.sync.write(source)));
  assert.equal(result.type, "image/png");
  const cropped = PNG.sync.read(Buffer.from(await result.arrayBuffer()));
  assert.equal(cropped.width, source.width);
  assert.equal(cropped.height, 167);
  assert.deepEqual(cropped.data, source.data.subarray(1004 * source.width * 4, 1171 * source.width * 4));
});

test("the full-page PNG can exclude the scrollbar from its width", async () => {
  const source = pageFixture(1002, 885);
  const result = await captureVisaMetric(renderer(PNG.sync.write(source)));
  const cropped = PNG.sync.read(Buffer.from(await result.arrayBuffer()));
  assert.equal(cropped.width, 885);
  assert.equal(cropped.height, 100);
  assert.deepEqual(cropped.data, source.data.subarray(601 * source.width * 4, 701 * source.width * 4));
});

test("a page that fits the viewport is valid, undersized and oversized frames are rejected", async () => {
  const result = await captureVisaMetric(renderer(PNG.sync.write(pageFixture(950))));
  assert.equal(PNG.sync.read(Buffer.from(await result.arrayBuffer())).height, 95);
  for (const [width, height] of [[200, 1200], [900, 40], [900, 100_000]]) {
    const frame = Buffer.from(png);
    frame.writeUInt32BE(width, 16);
    frame.writeUInt32BE(height, 20);
    await assert.rejects(captureVisaMetric(renderer(frame)), /UNEXPECTED_FRAME/);
  }
  await assert.rejects(captureVisaMetric(renderer(png.subarray(0, 40))), /INVALID_IMAGE/);
});

test("Microlink outage switches once to Browserless for the shared crop", async () => {
  for (const failure of [429, 503, "timeout"]) {
    const hosts = [];
    const read = async (url, init) => {
      hosts.push(url.hostname);
      if (hosts.length === 1) {
        assert.equal(url.searchParams.has("token"), false);
        if (failure === "timeout") throw new DOMException("timeout", "TimeoutError");
        return new Response(null, {status: failure});
      }
      assert.equal(url.searchParams.get("token"), "test-token");
      assert.equal(init.method, "POST");
      assert.equal(init.headers["Content-Type"], "application/json");
      const body = JSON.parse(init.body);
      assert.equal(url.pathname, "/function");
      assert.ok(body.code.includes(visaMetricPage));
      return Response.json({data: png.toString("base64")});
    };
    const bytes = await (await captureVisaMetric(read, "test-token")).arrayBuffer();
    const cropped = PNG.sync.read(Buffer.from(bytes));
    assert.equal(cropped.height, 120);
    assert.deepEqual(cropped.data, page.data.subarray(720 * page.width * 4, 840 * page.width * 4));
    assert.deepEqual(hosts, ["api.microlink.io", "production-sfo.browserless.io"]);
  }
});

test("no provider switch on an explicit origin denial", async () => {
  let calls = 0;
  await assert.rejects(captureVisaMetric(async () => {
    calls++;
    return Response.json({statusCode:403});
  }, "test-token"), /SOURCE_HTTP_403/);
  assert.equal(calls, 1);
});

test("link and command work in private chats and ignore groups, bots and different commands", () => {
  for (const value of ["/germany", "/germany@Europe_Unlocked_Dates_bot", "/start germany", "/start"]) {
    assert.deepEqual(screenshotCommand(update(8, value)), {requestId: 8, chatId: 42});
  }
  for (const value of ["/germany@another_bot", "/start other", "/germany germany", "/germany https://example.com"]) {
    assert.equal(screenshotCommand(update(8, value)), null);
  }
  const group = update(8);
  group.message.chat = {type: "supergroup", id: -10};
  assert.equal(screenshotCommand(group), null);
  const bot = update(8);
  bot.message.from.is_bot = true;
  assert.equal(screenshotCommand(bot), null);
});

test("a private command sends OCR text once on Telegram retries and takes a fresh picture for each new command", async t => {
  const url = "https://example.test/functions/v1/dates-bot/telegram";
  const token = "unit-test-only";
  const header = createHmac("sha256", token).update("Europe Unlocked/dates-bot/telegram/v1").digest("hex");
  const request = (msg, secret = header) => new Request(url, {method: "POST",
    headers: {"X-Telegram-Bot-Api-Secret-Token": secret}, body: JSON.stringify(msg)});
  const telegramMethods = [];
  const render = renderer();
  const fetchMock = t.mock.method(globalThis, "fetch", async (target, options) => {
    if (target !== "https://api.ocr.space/parse/image") return render(target, options);
    assert.equal(options.method, "POST");
    assert.equal(options.headers.apikey, testEnv.OCR_SPACE_API_KEY);
    const file = options.body.get("file");
    assert.equal(file.type, "image/png");
    const cropped = PNG.sync.read(Buffer.from(await file.arrayBuffer()));
    assert.equal(cropped.width, page.width);
    assert.equal(cropped.height, 120);
    return Response.json({ParsedResults: [{ParsedText: "sample text"}]});
  });
  let latest = 0;
  let sent = 0;
  const db = async (parts, ...values) => {
    if (parts.join("?").includes("last_request_id<?")) {
      assert.match(parts.join("?"), /chat_id=\? and last_request_id<\?/);
      const [next, recipient, incoming] = values;
      if (recipient !== 42 || incoming <= latest) return [];
      latest = next;
      return [{singleton: true}];
    }
    assert.match(parts.join("?"), /set last_result='sent'/);
    assert.equal(values.some(value => Buffer.isBuffer(value)), false);
    return [];
  };
  const telegram = async (_, method, form) => {
    telegramMethods.push(method);
    assert.equal(method, "sendMessage");
    assert.equal(form.chat_id, 42);
    assert.match(form.text, /sample text$/);
    return {message_id: ++sent, chat: {type: "private", id: 42}};
  };
  const handle = req => handleScreenshots(req, db, token, telegram, url);
  assert.equal((await handle(request(update(1), "wrong"))).status, 403);
  await handle(request(update(1, "Привет")));
  await handle(request(update(1, "/new")));
  const photo = update(1);
  delete photo.message.text;
  photo.message.photo = [{file_id: "photo"}];
  photo.message.caption = "Посмотри";
  await handle(request(photo));
  assert.equal(sent, 0);
  await handle(request(update(1, "/germany", 43)));
  assert.equal(fetchMock.mock.callCount(), 0);
  await handle(request(update(1, "/start germany")));
  await handle(request(update(1, "/start germany")));
  await handle(request(update(3)));
  assert.equal(sent, 2);
  assert.deepEqual(telegramMethods, ["sendMessage", "sendMessage"]);
  assert.equal(fetchMock.mock.callCount(), 6);
});

test("an unknown setup action is rejected before accessing the database or Telegram", async () => {
  const url = "https://example.test/functions/v1/dates-bot/telegram";
  const request = new Request(url + "/setup?action=unknown", {method: "POST"});
  assert.equal((await handleScreenshots(request, assert.fail, "test", assert.fail, url)).status, 400);
});

test("a blocked private chat or a mismatched receipt cannot confirm delivery", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ParsedResults: [{ParsedText: "sample text"}]}));
  const capture = async () => new Blob([png], {type: "image/png"});
  const blocked = async () => { throw new Error("sendMessage: Forbidden: bot was blocked by the user"); };
  assert.equal((await processScreenshot(42, "token", blocked, capture)).status, "start_required");
  const other = async () => ({message_id: 1, chat: {id: -10, type: "supergroup"}, photo: [{}]});
  assert.equal((await processScreenshot(42, "token", other, capture)).status, "unconfirmed");
});
