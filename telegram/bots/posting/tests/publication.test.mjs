import test from "node:test";
import assert from "node:assert/strict";
import {publicationChoice, offerButtons} from "../../../../supabase/functions/kira-editor/publication.mjs";
import {voiceInput} from "../../../../supabase/functions/kira-editor/voice.mjs";
import {privateText} from "../../../../supabase/functions/kira-editor/webhook.mjs";

function scenario() {
  const version = {id: 11, draft_id: 5, latest: true, status: "editing", body: "Готовый пост"};
  const sent = [];
  const db = async (sql, ...values) => {
    const query = sql.join("?");
    if (query.includes("select owner_id")) return [{owner_id: 1, publication_channel: -100777}];
    if (query.includes("select r.cancelled")) return [version];
    if (query.includes("set cancelled=true")) version.cancelled = true;
    if (query.includes("insert into posting.publications")) version.reserved = true;
    if (query.includes("set telegram_message_id=")) version.telegram_message_id = values[0];
    return [];
  };
  db.begin = fn => fn(db);
  const click = (action, from = 1) => publicationChoice(db, {token:"test"}, {id:"a", from:{id:from},
    message:{chat:{id:from,type:"private"},message_id:3}, data:action + ":7"}, async (_t, method, args) => {
    if (method === "sendMessage" && args.chat_id === -100777) sent.push(args);
    return {message_id:23};
  });
  return {click, sent, version};
}

test("only the owner can publish a current approved preview once", async () => {
  assert.deepEqual(offerButtons(7).inline_keyboard[0].map(b=>b.text), ["Опубликовать","Отмена"]);
  const {click, sent, version} = scenario();
  await click("post", 2);
  assert.equal(sent.length, 0);
  version.latest = false;
  await click("post");
  assert.equal(sent.length, 0);
  version.latest = true;
  await click("post");
  await click("post");
  assert.deepEqual(sent.map(s=>s.text), ["Готовый пост"]);
});
test("cancel leaves the text and makes a delayed publish tap ineffective", async () => {
  const {click, sent, version} = scenario();
  await click("cancel");
  await click("post");
  assert.equal(sent.length, 0);
  assert.equal(version.body, "Готовый пост");
});
test("voice uses Telegram file and multipart ASR; oversized audio stays local", async t => {
  const event = privateText({update_id:1,message:{from:{id:1},chat:{type:"private",id:1},voice:{file_id:"f",duration:4}}});
  const tg = async (_token, method) => {assert.equal(method, "getFile");return {file_path:"voice/file_1.oga"};};
  const config = {token:"test",deepseek:"key"};
  t.mock.method(globalThis,"fetch", async (url, init) => {
    if (url.includes("/file/bot")) return new Response(new Uint8Array([1,2,3]));
    assert.equal(url,"https://api.deepseek.com/v1/tools/asr");
    assert.equal(init.body.get("file").size,3);
    return Response.json({text:"Убери хэштег"});
  });
  assert.deepEqual(await voiceInput(event.voice,config,tg),{text:"Убери хэштег"});
  assert.match((await voiceInput({...event.voice,duration:121},config,tg)).error,/2 минут/);
});
