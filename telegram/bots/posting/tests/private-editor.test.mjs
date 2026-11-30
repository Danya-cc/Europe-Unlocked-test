import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateDraft, selectExamples } from "../../../../supabase/functions/kira-editor/editor.mjs";
import { composePost, footer, telegramMessage } from "../../../../supabase/functions/kira-editor/post.mjs";
import { prepare, privateText } from "../../../../supabase/functions/kira-editor/webhook.mjs";

test("owner's edits persist through the next revision and the Черновик button", async t => {
  const brief = "Я получила немецкую визу на один въезд.";
  const url = "https://example.org/trip";
  const saved = composePost({...draft, text: "20 ноября я получила визу. Вот [мой маршрут](" + url + ")."}, brief + " " + url);
  const versions = [{kind: "draft", body: saved, instruction: brief}];
  const tx = async (sql, ...params) => {
    const query = sql.join("?");
    if (query.includes("select id from posting.drafts")) return [{id: 1}];
    if (query.includes("select body from posting.versions")) return [versions.at(-1)];
    if (query.includes("select instruction, kind, body")) return versions;
    if (query.includes("posting.editorial_documents")) return db();
    if (query.includes("insert into posting.versions")) {
      versions.push({instruction: params[1], kind: params[2], body: params[3]});
      return [];
    }
    assert.fail(query);
  };
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({choices: [{message: {content: JSON.stringify({kind: "edit",
      changes: [{before: "Вот [мой маршрут]", after: "А вот [мой маршрут]"}]})}}]});
  });
  const send = instruction => prepare(tx, 1, instruction, "test");
  const first = await send("мне не нравятся длинные тире и хэштег");
  assert.equal(first, saved.replace("#статистика\n", "").replaceAll(" — ", " – "));
  assert.equal(await send("можешь убрать хэштег"), first);
  const link = first.match(/\[число въездов в визе\]\(([^)]+)\)/u);
  const unlinked = await send("убери ссылку из текста " + link[1]);
  assert.equal(unlinked, first.replace(link[0], "число въездов в визе"));
  assert.equal(calls, 0);
  const revised = await send("Добавь «А» перед «вот мой маршрут»");
  assert.equal(revised, unlinked.replace("Вот [мой маршрут]", "А вот [мой маршрут]"));
  assert.equal(calls, 1);
  const reopened = telegramMessage(await send("Черновик"));
  assert.deepEqual(reopened, telegramMessage(revised));
  assert.deepEqual(reopened.entities.filter(e => e.type === "text_link").map(e => e.url),
    [url, "https://t.me/bi_bikado", "https://t.me/Europe_Unl0cked"]);
});

const draft = {rubric: "статистика", title: "Виза для поездки к мужу 🇩🇪", text: "20 ноября я получила визу."};
const archive = readFileSync(new URL("../../../editorial/KIRA_POST_AUDIT.md", import.meta.url), "utf8");
const guide = readFileSync(new URL("../../../editorial/KIRA_STYLE_GUIDE.md", import.meta.url), "utf8");
const db = async () => [{filename: "KIRA_POST_AUDIT.md", body: archive}, {filename: "KIRA_STYLE_GUIDE.md", body: guide}];

test("personal visa result and a reader's question retrieve different real samples", () => {
  assert.equal(archive.match(/^\*\*Голос оригинала · /gm).length, 43);
  const samples = selectExamples(archive, "Я 20 ноября получила немецкую визу для поездки к мужу");
  assert.match(samples[0], /^№48 /);
  assert.match(samples[0], /Результат: однократная виза/);
  assert.doesNotMatch(samples.join("\n"), /Редакторское решение/);
  assert.match(selectExamples(archive, "Вопрос из бота о подтверждении средств")[0], /^№41 /);
});

test("Telegram ranges select the right letters after emoji and hidden link destinations", () => {
  const url = "https://example.org/guide";
  const source = "Я получила немецкую визу. Сошлись на " + url;
  const saved = composePost({...draft, text: "🧳 **Один въезд**. Посмотрите [памятку](" + url + ")."}, source);
  const {text, entities} = telegramMessage(saved);
  const spans = entities.map(e => [e.type, text.slice(e.offset, e.offset + e.length), e.url]);
  assert.deepEqual(spans.filter(e => e[0] === "text_link"), [
    ["text_link", "памятку", url],
    ["text_link", "@bi_bikado", "https://t.me/bi_bikado"],
    ["text_link", "@Europe_Unl0cked", "https://t.me/Europe_Unl0cked"],
  ]);
  assert.deepEqual(spans.filter(e => e[0] === "bold").map(e => e[1]), [draft.title, "Один въезд"]);
  assert.equal(spans.find(e => e[0] === "hashtag")[1], "#статистика");
  assert.equal(spans.filter(e => e[0] === "italic").length, 2);
  assert.ok(text.startsWith("#статистика\n" + draft.title + "\n\n"));
  assert.doesNotMatch(text, /\*\*|\]\(/u);
  assert.deepEqual(telegramMessage(saved), {text, entities});
});

test("a single footer survives revision, with tag placement by format", () => {
  const text = composePost({...draft, rubric: "нет", text: "Ответ.\n\n" + footer}, "Вопрос из бота");
  assert.ok(text.startsWith(draft.title + " #вопросответ\n\n"));
  assert.equal(text.match(/@bi_bikado/g).length, 1);
  assert.ok(!composePost({...draft, rubric: "вопросответ"}, "Объясни немецкий термин").includes("#"));
  assert.ok(composePost({...draft, rubric: "реальныйслучай"}, "Я 20 ноября получила визу").startsWith("#статистика\n"));
  assert.ok(composePost(draft, "Кейс клиента о визе").startsWith(draft.title + " #реальныйслучай"));
  assert.ok(!composePost(draft, "Я получила визу. Без хештегов.").includes("#"));
  assert.ok(!composePost({...draft, text: "Два маршрута. Время показов и цены мы не проверяли, уточните их."}, "").includes("не проверяли"));
  assert.deepEqual(telegramMessage("Прежний черновик или подсказка."), {text: "Прежний черновик или подсказка."});
  assert.throws(() => composePost({...draft, text: "См. https://t.me/europe_ulocked/7"}, ""), /EDITORIAL_LINK/);
});

test("a link sent on a word in the owner's message remains available to the editor", () => {
  const text = "🇩🇪 Вот разбор";
  const url = "https://example.org/post";
  const update = {update_id: 1, message: {chat: {type: "private", id: 1}, from: {id: 1},
    text, entities: [{type: "text_link", offset: text.indexOf("разбор"), length: 6, url}]}};
  assert.equal(privateText(update).text, "🇩🇪 Вот [разбор](" + url + ")");
});

test("a private single-entry result gets one verified explanation and no invented eligibility rule", () => {
  const brief = "Я 20 ноября получила визу на один въезд.";
  const saved = composePost(draft, brief);
  assert.match(saved, /01 означает один въезд/);
  assert.equal(saved.match(/MULT/g).length, 1);
  assert.ok(!composePost(draft, brief + " Только личная история.").includes("MULT"));
  assert.throws(() => composePost({...draft, text: "Для многократной визы всегда нужны три визы."}, brief), /EDITORIAL_CASE/);
  const scene = {...draft, text: "20 ноября я получила визу. Теперь сижу и перечитываю наклейку."};
  assert.doesNotMatch(composePost(scene, brief), /сижу/u);
  assert.match(composePost(scene, brief + " Теперь сижу и перечитываю наклейку."), /сижу/u);
  const quote = {...draft, text: "«Я так и не поняла, куда идти». Проверьте адрес."};
  assert.doesNotMatch(composePost(quote, "Вопрос из бота передан своими словами."), /«/u);
  assert.match(composePost(quote, "Вопрос из бота: «Я так и не поняла, куда идти»."), /«/u);
});

test("only ready drafts go to copy edit, with the owner's facts and real samples", async t => {
  const answers = [
    {kind: "question", text: "Пришли источник и дату."},
    {kind: "draft", ...draft}, {kind: "draft", ...draft, text: "20 ноября я получила визу для поездки к мужу."},
  ];
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    calls.push(JSON.parse(options.body));
    return Response.json({choices: [{message: {content: JSON.stringify(answers.shift())}}]});
  });
  const question = await generateDraft(db, [], "Нужны текущие сроки.", "local-test");
  assert.equal(question.kind, "question");
  assert.equal(calls.length, 1);
  const ready = await generateDraft(db, [], "20 ноября я получила немецкую визу для поездки к мужу.", "local-test");
  assert.equal(calls.length, 3);
  assert.match(calls[2].messages[0].content, /№48/);
  assert.match(calls[2].messages.at(-1).content, /20 ноября/);
  assert.match(ready.text, /визу для поездки к мужу/);
  assert.equal(ready.text.match(/@bi_bikado/g).length, 1);
});

test("temporary copy-editor failure preserves the validated draft", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (calls++) return new Response(null, {status: 503});
    return Response.json({choices: [{message: {content: JSON.stringify({kind: "draft", ...draft})}}]});
  });
  const reply = await generateDraft(db, [], "Личный результат", "local-test");
  assert.equal(reply.text, composePost(draft, ""));
});
