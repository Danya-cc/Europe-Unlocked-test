import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createRequire } from "node:module";
import { handleScreenshots, screenshotCommand, sendScreenshot } from "../../../../supabase/functions/dates-bot/screenshots.mjs";
import { captureVisaMetric, visaMetricPage } from "../../../../supabase/functions/dates-bot/visametric.mjs";
import { recognizeAnnouncement, sendAnnouncement } from "../../../../supabase/functions/dates-bot/notice-ocr.mjs";
const {PNG} = createRequire(new URL("../../../../supabase/functions/dates-bot/package.json", import.meta.url))("pngjs");

// A 750 × 400 one-bit PNG, independent of the live site's text and verification image.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAu4AAAGQAQAAAADZpthLAAAAPElEQVR4nO3BMQEAAADCoPVPbQlPoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIBOBpRwAAGPFb8bAAAAAElFTkSuQmCC", "base64");
const asset = "https://iad.microlink.io/sample.png";
const notice = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAcoAAAFQAQAAAAAXGgNUAAAAKklEQVR4nO3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAAAAAAAAAAAECXBk1wAAHrTRFVAAAAAElFTkSuQmCC", "base64");
const noticeAsset = "https://iad.microlink.io/notice.png";
const update = (id, text = "/germany", from = 42) => ({update_id: id + 900,
  message: {message_id: id, text, from: {id: from}, chat: {type: "private", id: from}}});

function renderer(bytes = png, noticeBytes = notice) {
  return async (url, init) => {
    if (String(url) === "https://api.ocr.space/parse/image") {
      assert.equal(init.headers.apikey, "test-key");
      assert.equal(init.body.get("language"), "rus");
      assert.deepEqual(Buffer.from(await init.body.get("file").arrayBuffer()), notice);
      return Response.json({OCRExitCode: 1, IsErroredOnProcessing: false,
        ParsedResults: [{FileParseExitCode: 1, ParsedText: "Публичное объявление\r\n"}]});
    }
    assert.equal(init?.headers?.apikey, undefined);
    if (url.href === noticeAsset) return new Response(noticeBytes, {headers: {"Content-Type": "image/png"}});
    if (url.href === asset) return new Response(bytes, {headers: {"Content-Type": "image/png"}});
    assert.equal(url.origin, "https://api.microlink.io");
    assert.equal(url.searchParams.get("force"), "true");
    assert.equal(url.searchParams.get("url"), visaMetricPage);
    const element = url.searchParams.get("screenshot.element");
    if (element.includes(" ul:")) {
      assert.equal(url.searchParams.has("styles"), false);
      assert.equal(url.searchParams.get("waitForSelector"), ".intro_bg .karsilama-metin ul");
      return Response.json({status:"success",data:{url:visaMetricPage,screenshot:{type:"png",size:noticeBytes.length,url:noticeAsset}}});
    }
    assert.match(element, /mailConfirmCodeControl/);
    assert.match(url.searchParams.get("styles"), /visibility: hidden/);
    return Response.json({status: "success", data: {url: visaMetricPage,
      screenshot: {type: "png", size: bytes.length, width: 900, height: 950, url: asset}}});
  };
}

test("the capture preserves the bottom 40% pixel for pixel at the original width", async () => {
  const source = new PNG({width:750,height:673});
  for (let y=0; y<source.height; y++) source.data.fill(y % 251, y*source.width*4, (y+1)*source.width*4);
  const result = await captureVisaMetric(renderer(PNG.sync.write(source)));
  assert.equal(result.type, "image/png");
  const cropped = PNG.sync.read(Buffer.from(await result.arrayBuffer()));
  assert.equal(cropped.width, source.width);
  assert.equal(cropped.height, 269);
  assert.deepEqual(cropped.data, source.data.subarray(404*source.width*4));
});

test("the capture rejects a viewport or truncated PNG", async () => {
  const viewport = Buffer.from(png);
  viewport.writeUInt32BE(900, 16);
  await assert.rejects(captureVisaMetric(renderer(viewport)), /UNEXPECTED_FRAME/);
  await assert.rejects(captureVisaMetric(renderer(png.subarray(0, 40))), /INVALID_IMAGE/);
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

test("a private command uploads once on Telegram retries and a new command takes another picture", async t => {
  const url = "https://example.test/functions/v1/dates-bot/telegram";
  const token = "unit-test-only";
  const header = createHmac("sha256", token).update("Europe Unlocked/dates-bot/telegram/v1").digest("hex");
  const request = (msg, secret = header) => new Request(url, {method: "POST",
    headers: {"X-Telegram-Bot-Api-Secret-Token": secret}, body: JSON.stringify(msg)});
  const fetchMock = t.mock.method(globalThis, "fetch", renderer());
  let latest = 0;
  let sent = 0;
  let ocrReplies = 0;
  const db = async (parts, ...values) => {
    if (parts.join("?").includes("last_request_id<?")) {
      assert.match(parts.join("?"), /chat_id=\? and last_request_id<\?/);
      const [next, recipient, incoming] = values;
      if (recipient !== 42 || incoming <= latest) return [];
      latest = next;
      return [{singleton: true}];
    }
    assert.match(parts.join("?"), /set last_result='sent'/);
    return [];
  };
  const telegram = async (_, method, form) => {
    if (method === "sendMessage") {
      assert.equal(form.chat_id, 42);
      assert.equal(form.reply_parameters.message_id, sent);
      assert.equal(form.text, "Текст объявления · OCR.Space\n\nПубличное объявление");
      ocrReplies++;
      return {message_id: 100+ocrReplies, chat:{type:"private",id:42}};
    }
    assert.equal(method, "sendPhoto");
    assert.equal(form.get("chat_id"), "42");
    assert.equal(form.get("photo").type, "image/png");
    const cropped = PNG.sync.read(Buffer.from(await form.get("photo").arrayBuffer()));
    assert.equal(cropped.width, 750);
    assert.equal(cropped.height, 160);
    assert.match(form.get("caption"), /мск/);
    return {message_id: ++sent, chat: {type: "private", id: 42}, photo: [{file_id: "test"}]};
  };
  const handle = req => handleScreenshots(req, db, token, telegram, url, "test-key");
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
  assert.equal(ocrReplies, 2);
  assert.equal(fetchMock.mock.callCount(), 10);
});

test("a full-form fallback cannot be sent to OCR, and provider failure is reported to the owner", async () => {
  await assert.rejects(recognizeAnnouncement("test-key", renderer(png, png)), /UNEXPECTED_FRAME/);
  let notified = false;
  const telegram = async (_, method, data) => {
    assert.equal(method, "sendMessage");
    assert.equal(data.reply_parameters.message_id, 3);
    assert.match(data.text, /Не удалось/);
    notified = true;
    return {message_id:4,chat:{id:42,type:"private"}};
  };
  const result = await sendAnnouncement("", 42, 3, "token", telegram);
  assert.deepEqual(result, {status:"OCR_KEY_MISSING",messageId:4});
  assert.ok(notified);
});

test("a blocked private chat or a mismatched receipt cannot confirm delivery", async () => {
  const capture = async () => new Blob([png], {type: "image/png"});
  const blocked = async () => { throw new Error("sendPhoto: Forbidden: bot was blocked by the user"); };
  assert.equal((await sendScreenshot(42, "token", blocked, capture)).status, "start_required");
  const other = async () => ({message_id: 1, chat: {id: -10, type: "supergroup"}, photo: [{}]});
  assert.equal((await sendScreenshot(42, "token", other, capture)).status, "unconfirmed");
});
