import { composePost, editableCopy, formattingEdit, needsEntryNote, validateRevision } from "./post.mjs";

const styleName = "KIRA_STYLE_GUIDE.md";
const auditName = "KIRA_POST_AUDIT.md";

const instructions = `Ты редактор Europe Unlocked. С владельцем в личке говори на «ты», без обращения по имени. Готовый пост адресован читателям Киры на «вы».
Сначала определи жанр по содержанию запроса. Пиши голосом автора из приложенных фрагментов. Гайд — редакционные ориентиры; факты для конкретного поста даёт владелец. При правке сохрани исходные факты и всё, что владелец не просил менять.

Для личного визового результата важны три вещи. (1) В первой части от первого лица назови точную дату, страну, цель и результат, если они даны. (2) Оставь живую деталь из рассказа владельца. (3) Перейди к реальному следующему вопросу читателя и ответь. При одном въезде, например, что смотреть на наклейке и что это означает для следующей поездки? Уместный термин назови на языке документа и тут же расшифруй по-русски. Выбери один полезный разбор. Если попросили только историю без пояснений, это важнее схемы.
Для ответа на настоящий вопрос подписчика дай сам вопрос, прямой ответ и одну развилку с конкретным примером. В подборке городов назови, кому подойдёт каждое место, куда там пойти и почему. В обновлении достаточно изменения и его последствия. В опросе дай вопрос и варианты. Темп и длину выбирай по материалу. В перечне держи общий принцип для всех пунктов. Допускаются флаг в заголовке, один уместный знак у пояснения, короткая реплика рядом с точной формулировкой из документа.

Перед ответом проверь каждый абзац. Убраны ли обещания что-то рассказать, сцены с форумами, выдуманные цитаты, повторы вывода и общие слова о важности подготовки? Есть ли новое действие, условие или деталь там, где читатель задаст следующий вопрос? Не приписывай Кире документы, эмоции, поездки и разговоры сверх задания. Не превращай частный результат в прогноз. Если нужен текущий визовый порядок, стоимость, срок, статистика или доступность записи, нужны датированная выдержка и официальный источник. Если без этого нельзя ответить по существу — верни question. Для рассказа о личном результате достаточно фактов владельца и уместного определения из раздела «Термины, проверенные» гайда. Ты не открываешь ссылки.

Верни JSON. Для draft поля {"kind":"draft","rubric":"нет","title":"короткий заголовок","text":"основной текст"}. rubric принимает «статистика» для подтверждённого результата выдачи визы Кире; «реальныйслучай» для описанного владельцем случая другого заявителя; «вопросответ» для реально полученного вопроса подписчика. Иначе «нет». Просьба владельца написать пост в форме вопроса сама по себе не означает, что вопрос пришёл в бот канала.
В title не ставь хештеги. В text не повторяй заголовок. Между абзацами оставляй пустую строку. До 3600 знаков для текста. Полужирным через **...** можно выделить короткий подзаголовок или поле документа. Остальной текст обычный. Смысловая концовка отвечает на вопрос поста. Подпись, хештег и контакт добавит приложение — не дублируй их в тексте, в том числе при правке. Не дописывай второй призыв «напишите мне». Если владелец просит конкретное действие, сохрани его. Допустима ссылка в форме [название материала](https://...) лишь с точным адресом из задания владельца или со ссылкой на официальный источник из раздела проверенных терминов, если это нужно читателю. Никогда не переноси адреса, статистику или реальные события из образцов в новый пост. Для уточнения или служебной просьбы верни {"kind":"question","text":"короткий ответ владельцу"}. Работа идёт только в личке.`;

const genres = [
  ["вопрос из бота", /(?:подписчи[кц]|читател[ьья]|в бот.{0,25}(?:приш[её]л|поступил|вопрос)|вопрос из бота)/iu],
  ["личный результат", /(?:получил[аи]|(?:мне|нам) (?:дали|одобрили|выдали)).{0,45}виз|(?:мне|я).{0,20}визу.{0,20}(?:дали|одобрили)|поездк[ауи] к мужу/iu],
  ["чужой случай", /реальный случай|кейс клиент|случай (?:клиент|заявител)/iu],
  ["опрос", /(?:опрос|варианты (?:ответа|голосования))/iu],
  ["знакомство", /(?:знакомств|рассказ(?:ать|ать пост) о себе)/iu],
  ["путешествия", /(?:подборк[ау] город|куда (?:съездить|поехать|сходить)|прогулк|набережн|фуникул[её]р|что посмотреть|маршрут по город)/iu],
  ["дополнение", /(?:короткое обновление|апдейт|возобнови|восстанови|дополнени)/iu],
  ["новость", /(?:новость|новости|сообщение о сбое)/iu],
  ["памятка", /(?:памятк|чек-лист|наклейк)/iu],
  ["сервис", /(?:мои услуги|как я помогаю|консультаци)/iu],
  ["навигация", /(?:навигаци|закрепл[её]нный пост)/iu],
];

const copyDesk = `Заключительная редактура перед возвратом JSON.
• Личный результат — это рубрика автора. Для визового кейса годится заголовок «Реальный визовый кейс» со страной и флагом. В начале поставь рядом цель поездки и дату. Дай сначала услышать Киру, затем разверни тему для читателя: какой конкретный вопрос возникает и что можно о нём сказать из известных фактов? Вместо повторения цели по второй раз расскажи, во что Кира раньше верила и откуда взялось это убеждение.
• Если есть материал для обсуждения многократных виз, сильнее раскрыть понятное различие с MULT или привести уместное условие из датированного решения ЕК со ссылкой. Не приписывай автору право на исключение или вид поданных документов. Не делай лекцию о наклейке, страховке и сорвавшейся поездке одновременно. Не обещай ничего от лица автора о её дальнейших планах.
• После фразы «в моём случае» нет нужды дописывать «это мой результат, не обещание для всех». Такое предупреждение, служебные пометки «мы не проверяли» и искусственные выводы вроде «ответ оказался проще» убери до отправки. Говори о том, что известно. Точную цитату подписчика используй только при дословном исходнике; пересказ оформляй без кавычек. На служебный вопрос отвечай владельцу на «ты», коротко.
• В подборке начинай с содержательного выбора или места. Не повторяй вопрос заголовка, потом «Короткий ответ», потом тот же выбор. У каждого места пусть будет свой узнаваемый штрих. Визовые подробности не нужны в ответе про прогулку или стык двух бронирований.
• Проверь окончания абзацев. Если два абзаца приводят к одной мысли, оставь более предметный. Если предложение нельзя произнести в обычном разговоре, замени его словами автора. Верни только готовый JSON.`;

export function selectExamples(audit, topic) {
  const cards = audit.replaceAll("\r\n", "\n").match(/^### \[№[\s\S]*?(?=^<a id=|^## |(?![\s\S]))/gm) ?? [];
  const words = new Set((topic.toLowerCase().match(/[а-яё]{4,}/gu) ?? []).map(w => w.slice(0, 5)));
  const preferred = genres.find(([, pattern]) => pattern.test(topic))?.[0];
  const samples = [];
  for (const card of cards) {
    const voice = card.match(/^\*\*Голос оригинала · ([^.]+)\.\*\* (.+)$/mu);
    if (!voice) continue;
    const heading = card.split("\n", 1)[0].split(") · ").at(-1);
    const id = card.match(/^### \[№(\d+)/u)[1];
    const title = heading.toLowerCase();
    const excerpt = voice[2].toLowerCase();
    let score = voice[1] === preferred ? 25 : 0;
    for (const word of words) score += (title.includes(word) ? 3 : 0) + Number(excerpt.includes(word));
    samples.push({score, text: "№" + id + " · " + heading + " (" + voice[1] + ")\n" + voice[2]});
  }
  return samples.sort((a, b) => b.score - a.score).slice(0, 3).map(x => x.text);
}

export async function generateDraft(db, history, request, key) {
  const previous = history.findLast(row => row.kind === "draft")?.body;
  if (previous) {
    const edited = formattingEdit(previous, request);
    if (edited !== null) return {kind: "draft", text: edited};
  }
  const rows = await db`select filename, body from posting.editorial_documents`;
  const documents = Object.fromEntries(rows.map(row => [row.filename, row.body]));
  if (!documents[styleName] || !documents[auditName]) throw new Error("EDITORIAL_DOCUMENTS_MISSING");
  const brief = [...history.map(x => x.instruction), request].join("\n");
  const samples = selectExamples(documents[auditName], brief);
  if (!samples.length) throw new Error("EDITORIAL_EXAMPLES_MISSING");
  // The file links in the human guide open an offline export. They aren't links for Telegram.
  const fullGuide = documents[styleName]
    .replace(/<a id="examples"><\/a>[\s\S]*?(?=<a id="checks">)/u, "")
    .replace(/\[([^\]]+)\]\((?!https?:\/\/)[^)]+\)/gu, "$1");
  const factSection = fullGuide.match(/^\*\*Термины, проверенные[\s\S]+?(?=^## |(?![\s\S]))/mu)?.[0] ?? "";
  // Eligibility rules and a financial undertaking need their own question and facts.
  // A family visit alone is evidence for neither in the author's own case.
  const terms = factSection.split("\n\n").filter(paragraph => {
    if (paragraph.startsWith("Для исторического контекста"))
      return /мультивиз|многократн|решени[ея] (?:ЕК|Еврокомиссии)|услови[яй] выдачи/iu.test(brief);
    if (paragraph.startsWith("Verpflichtungserklärung"))
      return /verpflichtungserkl|поручител|обязательство.*расход/iu.test(brief);
    return true;
  }).join("\n\n");
  const guide = fullGuide.replace(factSection, terms);
  if (previous) {
    const messages = [
      {role: "system", content: [
        "Ты редактируешь сохранённый пост Киры в личке с владельцем. Последняя команда важнее образцов оформления. Верни JSON {kind:'edit',changes:[{before:'точная уникальная подстрока',after:'замена'}]}. Каждую замену считай относительно исходной версии. Сохрани всё остальное побуквенно. Можно удалить фрагмент пустой заменой. При большой переработке замени соответствующие абзацы. Обычная правка не требует писать весь пост заново.",
        "Редактируй и рубрику, и пояснения, и подпись, если этого просят. При снятии гиперссылки оставь видимые слова. Просьба удалить ссылку из текста не затрагивает контакты в подписи. Учитывай все части команды. Не возвращай удалённое в следующих версиях. Не добавляй вымышленные факты. Для нового визового правила нужен официальный источник и дата. Для уточнений, вопросов и неоднозначного выбора верни {kind:'question',text:'короткий ответ'}.",
        guide, ...samples,
      ].join("\n\n")},
      {role: "user", content: JSON.stringify({история: history.map(h => ({просьба: h.instruction,
        уточнение: h.kind === "question" ? h.body : undefined})), текущий_пост: previous, правка: request})},
    ];
    const signal = AbortSignal.timeout(55000);
    for (let attempt = 0; attempt < 2; attempt++) {
      const answer = await modelAnswer(messages, key, signal);
      if (answer?.kind === "question" && typeof answer.text === "string" && answer.text.trim() && answer.text.length <= 4096)
        return {kind: "question", text: answer.text.trim()};
      try {
        const revised = applyEdits(previous, answer);
        return {kind: "draft", text: validateRevision(revised, previous + "\n" + brief + "\n" + terms)};
      } catch (error) {
        if (attempt) throw error;
        messages.push({role: "user", content: "Проверь замены. before должен встречаться в текущем посте ровно один раз. Замены не пересекаются. Используй только известные адреса. Если правка уже выполнена или непонятна, ответь kind=question."});
      }
    }
  }
  const caseInstruction = needsEntryNote(brief)
    ? "Для этого короткого личного кейса текст модели — ТОЛЬКО рассказ от первого лица на данных владельца. Два или три абзаца: новость, результат, что и от кого автор слышала раньше. Назови цель поездки один раз. Заверши живой личной деталью. Приложение само добавит после рассказа проверенное пояснение про 01/MULT со ссылкой. Не пиши сам никакого визового объяснения, общей рекомендации, правил о родственниках и вступления к этой вставке. При правках предыдущую готовую справку в text также не копируй."
    : "";
  const messages = [{role: "system", content: ["Гайд редактора", guide,
    "Фрагменты оригиналов. Это образцы интонации; факты относятся только к данным публикациям.", ...samples,
    instructions, copyDesk, caseInstruction].join("\n\n")}];
  for (const row of history) {
    messages.push({role: "user", content: row.instruction});
    messages.push({role: "assistant", content: JSON.stringify({kind: row.kind, text: row.body})});
  }
  messages.push({role: "user", content: request});
  const signal = AbortSignal.timeout(55000);
  const source = brief + "\n" + terms;
  let first;
  try {
    first = await requestDraft(messages, key, source, brief, signal);
  } catch (error) {
    if (!["DEEPSEEK_FORMAT", "EDITORIAL_LINK", "EDITORIAL_CASE"].includes(error.message)) throw error;
    messages.push({role: "user", content: "Повтори ответ в заданном формате JSON. У draft должны быть rubric, title и text. Не вставляй подпись, неподтверждённые адреса или хештеги в title и text. Для уточнения используй question. " + caseInstruction});
    first = await requestDraft(messages, key, source, brief, signal);
  }
  if (first.kind === "question") return first;

  // A separate copy edit sees the owner's facts, the current version and real samples.
  // Keep the validated draft if the optional second call is unavailable.
  const edit = [
    {role: "system", content: [
      "Ты выпускающий редактор Киры. Даны подлинные фрагменты канала, факты владельца и первый черновик. Сдай готовый текст, который Кира могла бы произнести вслух. Факты, дата и пожелания владельца обязательны. При точечной правке остальной текст сохраняй.",
      ...samples, terms,
      "Отредактируй изнутри жанра. В личном посте оставь одну авторскую новость, один живой поворот и полезное пояснение читателю. Не повторяй цель или результат дважды. Из двух фраз «знакомые говорили то же самое» и «в агентствах слышала это же» собери одну нормальную фразу. Пустые связки «практическое следствие простое», «это мой результат, не обещание всем» убирай. Уместно оставить термин в скобках, как у Киры.",
      "Если семейный визовый кейс переходит к вопросу про мульт, объясни именно многократный въезд (MULT). Дай настоящий ответ, чем он отличается от одного въезда и почему одной цели «к родственнику» мало, без предположений о супруге или поданных документах. Для исторического контекста можно сослаться на точно датированную справку ЕК с областью действия. Расшифровывай Verpflichtungserklärung только если речь о самом поручительстве. Цифры одобрений и сроки из старого канала не являются источником. Если владелец просит только личную историю — соблюдай его просьбу.",
      "В ответе о стыке бронирований хватит прямого ответа, одного примера с датами и одной проверки. В подборке дай по одному выразительному абзацу на место. Заверши на узнаваемой детали. Не возвращайся к тому же ответу в «итоге». Не пересказывай служебные пометки о непроверенных фактах и не выдавай пересказ за цитату. Оставь шутку, эмоцию и вопрос, если они вытекают из материала.",
      "Верни только JSON с kind=draft, rubric (нет / статистика / реальныйслучай / вопросответ), коротким title и основным text. Отделяй смысловые абзацы пустой строкой. Убери второй рекламный призыв. Приложение само добавляет тег и обе строки подписи. Не проси присылать паспорта или их фото. Ссылку на упомянутый источник придавай словам [название](точный URL) из задания или проверенной справки. До 3600 знаков.",
      caseInstruction,
    ].join("\n\n")},
    ...history.slice(-1).map(h => ({role: "user", content: "Предыдущая версия для правки:\n" + h.body})),
    {role: "user", content: JSON.stringify({задание: brief, последняя_правка: request,
      черновик: editableCopy(first.text)})},
  ];
  try {
    const polished = await requestDraft(edit, key, source, brief, signal);
    return polished.kind === "draft" ? polished : first;
  } catch (error) {
    if (error.name !== "TimeoutError" && error.name !== "AbortError" &&
        !/^(?:DEEPSEEK_|EDITORIAL_(?:LINK|CASE))/u.test(error.message) && !(error instanceof TypeError)) throw error;
    return first;
  }
}

function applyEdits(original, answer) {
  if (answer?.kind !== "edit" || !Array.isArray(answer.changes) || !answer.changes.length) throw new Error("DEEPSEEK_FORMAT");
  const edits = answer.changes.map(({before, after}) => {
    if (typeof before !== "string" || !before || typeof after !== "string") throw new Error("DEEPSEEK_FORMAT");
    const start = original.indexOf(before);
    if (start < 0 || original.indexOf(before, start + 1) >= 0) throw new Error("DEEPSEEK_FORMAT");
    return {start, end: start + before.length, after};
  }).sort((a, b) => b.start - a.start);
  let text = original;
  let boundary = original.length;
  for (const edit of edits) {
    if (edit.end > boundary) throw new Error("DEEPSEEK_FORMAT");
    text = text.slice(0, edit.start) + edit.after + text.slice(edit.end);
    boundary = edit.start;
  }
  if (text === original) throw new Error("DEEPSEEK_FORMAT");
  return text.trim();
}

async function modelAnswer(messages, key, signal) {
  const response = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST", signal,
    headers: {"Authorization": "Bearer " + key, "Content-Type": "application/json"},
    body: JSON.stringify({model: "deepseek-flash", thinking: {type: "disabled"}, temperature: 0.55,
      messages, max_tokens: 3000, response_format: {type: "json_object"}}),
  });
  if (!response.ok) throw new Error("DEEPSEEK_" + response.status);
  const result = await response.json();
  let answer;
  try { answer = JSON.parse(result.choices[0].message.content); }
  catch { throw new Error("DEEPSEEK_FORMAT"); }
  return answer;
}

async function requestDraft(messages, key, source, brief, signal) {
  const answer = await modelAnswer(messages, key, signal);
  const text = typeof answer?.text === "string" ? answer.text.trim() : "";
  if (!["draft", "question"].includes(answer?.kind) || !text || text.length > 4096) {
    throw new Error("DEEPSEEK_FORMAT");
  }
  if (answer.kind === "question") return {kind: "question", text};
  return {kind: "draft", text: composePost(answer, source, brief)};
}
