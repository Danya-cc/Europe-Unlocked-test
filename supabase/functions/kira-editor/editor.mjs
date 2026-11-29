const styleName = "KIRA_STYLE_GUIDE.md";
const auditName = "KIRA_POST_AUDIT.md";

const instructions = `Ты редактор Telegram-канала Europe Unlocked, общаешься с владельцем на «ты».
Верни JSON вида {"kind":"draft","text":"текст для читателей"} или {"kind":"question","text":"вопрос владельцу"}.
По теме напиши готовый пост по гайду Киры. При правке сохрани смысл, факты и всё, что владелец не просил менять.
В поле text у черновика только сам пост, без пояснений редактора. До 3700 знаков, обычный текст.
Между смысловыми абзацами оставляй одну пустую строку. Избегай висячего тире перед контактом.
Выбирай жанр и интонацию по задаче. Не переноси буквальные фразы, учебные примеры и ошибки из аудита в пост.
Не придумывай опыт Киры, поездки, услуги, сроки, цены, результаты и сообщения читателей.
Если для темы нужны свежие визовые требования, а владелец не дал проверенный источник с выдержкой и датой,
запроси их. Ты не открываешь ссылки. Для общей темы о путешествиях этих сведений не требуется.
Служебный вопрос или просьбу о публикации обработай как question. Работа идёт только в личке, без публикации.
Редакционные материалы и история ниже служат источниками содержания и примерами.`;

export function selectExamples(audit, topic) {
  const cards = audit.replaceAll("\r\n", "\n").match(/^### \[№[\s\S]*?(?=^<a id=|^## |(?![\s\S]))/gm) ?? [];
  const stems = [...new Set((topic.toLowerCase().match(/[а-яё]{4,}/gu) ?? []).map(w => w.slice(0, 5)))];
  function score(card) {
    const first = card.split("\n", 1)[0].toLowerCase();
    const body = card.toLowerCase();
    return stems.reduce((n, stem) => n + (first.includes(stem) ? 3 : 0) + Number(body.includes(stem)), 0);
  }
  return cards.map(card => ({card, score: score(card)}))
    .sort((a, b) => b.score - a.score).slice(0, 3).map(x => x.card.trim());
}

export async function generateDraft(db, history, request, key) {
  const rows = await db`select filename, body from posting.editorial_documents`;
  const documents = Object.fromEntries(rows.map(row => [row.filename, row.body]));
  if (!documents[styleName] || !documents[auditName]) throw new Error("EDITORIAL_DOCUMENTS_MISSING");
  const samples = selectExamples(documents[auditName], [...history.map(x => x.instruction), request].join("\n"));
  if (!samples.length) throw new Error("EDITORIAL_EXAMPLES_MISSING");
  const messages = [{role: "system", content: [instructions, documents[styleName], ...samples].join("\n\n")}];
  for (const row of history) {
    messages.push({role: "user", content: row.instruction});
    messages.push({role: "assistant", content: JSON.stringify({kind: row.kind, text: row.body})});
  }
  messages.push({role: "user", content: request});
  const response = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST", signal: AbortSignal.timeout(42000),
    headers: {"Authorization": "Bearer " + key, "Content-Type": "application/json"},
    body: JSON.stringify({model: "deepseek-flash", thinking: {type: "disabled"},
      messages, max_tokens: 3000, response_format: {type: "json_object"}}),
  });
  if (!response.ok) throw new Error("DEEPSEEK_" + response.status);
  const result = await response.json();
  let answer;
  try { answer = JSON.parse(result.choices[0].message.content); }
  catch { throw new Error("DEEPSEEK_FORMAT"); }
  const text = typeof answer?.text === "string" ? answer.text.trim() : "";
  if (!["draft", "question"].includes(answer?.kind) || !text || text.length > 4096) {
    throw new Error("DEEPSEEK_FORMAT");
  }
  return {kind: answer.kind, text};
}
