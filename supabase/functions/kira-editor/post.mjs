const contact = "@bi_bikado";
export const channel = globalThis.Deno?.env.get("TEST_POSTING_CHANNEL") ?? "@Europe_Unl0cked";
const contactLine = "⭐️ Если нужна помощь с визой или консультация, напишите мне в ЛС " + contact;
const channelLine = channel + " · визы в Европу без мифов и лишней бюрократии";
export const footer = contactLine + "\n\n" + channelLine;

const tags = new Set(["статистика", "реальныйслучай", "вопросответ"]);
const knownFooter = /^(?:[^\p{L}\p{N}@]*(?:Для помощи|Для связи|За консультацией|Если нужна помощь|Если вам нужна помощь|Напишите мне)[^\n]*@bi_bikado[.!]?|[^\p{L}\p{N}@]*@bi_bikado[.!]?|@europe_(?:unlocked|unloked|ulocked|unl0cked)\b[^\n]*)$/iu;
const knownTags = /(?:^|\s)#(?:статистика|реальныйслучай|вопросответ)(?![\p{L}\p{N}_])/gu;
const inlineMarkup = /\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)|\*\*([^*\n]+)\*\*/gu;
const bareUrl = /https?:\/\/[^\s<>\[\]()]+/giu;
const mention = /(?<![\p{L}\p{N}._%+-])@[A-Za-z][A-Za-z0-9_]{3,31}\b/gu;

// Scope a tag to the provenance supplied by the owner, not the model's headline.
function postRubric(source) {
  const explicit = [...source.matchAll(/(?:без (?:хештегов|хэштегов|тегов)|(?:убери|сними|не ставь) (?:х[еэ]штег|тег)|(?:поставь|добавь|оставь|используй)\s+(?:(?:х[еэ]штег|тег)\s+)?#(статистика|реальныйслучай|вопросответ))/giu)].at(-1);
  if (explicit) return explicit[1]?.toLowerCase() ?? "нет";
  if (/(?:вопрос (?:из бота|подписчи[кц]|читател)|(?:подписчи[кц]\p{L}*|читательниц\p{L}*|читатель)\s+(?:присла|спроси|написа)|в бот (?:приш[её]л|поступил) вопрос)/iu.test(source)) return "вопросответ";
  if (/(?:кейс|история|случай) (?:наш(?:его|ей) )?(?:клиент|заявител)|(?:моей клиентке|моему клиенту|заявителю) (?:одобрили|выдали|отказали)/iu.test(source)) return "реальныйслучай";
  const mine = /(?:(?:^|[^\p{L}])я\s+[^.!?\n]{0,65}получила|(?:мне|нам)\s+[^.!?\n]{0,28}(?:дали|выдали|одобрили)|(?:^|[.!?]\s+|\n)получила)\s+[^.!?\n]{0,50}(?:виз|шенген|въезд)/iu;
  return mine.test(source) ? "статистика" : "нет";
}

function urlsIn(source) {
  return Array.from(source.matchAll(bareUrl), m => m[0].replace(/[.,;:!?»”]+$/u, ""));
}

// Handle unambiguous formatting requests directly on the saved Telegram copy.
// A compound or ambiguous instruction goes to the revision editor in full.
export function formattingEdit(saved, request) {
  const command = request.trim().replace(/[.!?]+$/u, "");
  if (/^(?:мне не нравятся|убери|убрать) длинные тире и х[еэ]штег[и]?$/iu.test(command)) {
    const withoutTag = formattingEdit(saved, "убери хэштег");
    // En dash keeps the sentence grammatical and doesn't change the linked words.
    return withoutTag?.replaceAll(" — ", " – ") ?? null;
  }
  const remove = /^(?:пожалуйста[, ]+)?(?:можешь\s+)?(?:убери|убрать|удали|удалить|сними|снять)\s+/iu;
  if (!remove.test(command)) return null;
  const target = command.replace(remove, "").trim();
  const both = target.match(/^(?:х[еэ]штег|тег) и (ссылку(?: .+)?)$/iu);
  if (both) {
    const withoutTag = formattingEdit(saved, "убери хэштег");
    return withoutTag === null ? null : formattingEdit(withoutTag, "убери " + both[1]);
  }
  const tag = target.match(/^(?:этот |все )?(?:х[еэ]штег[и]?|тег[и]?)(?:\s+(#[\p{L}\p{N}_]+))?(?: в начале(?: текста| поста)?)?$/iu);
  const hasFooter = saved.endsWith("\n\n" + footer);
  const body = hasFooter ? saved.slice(0, -footer.length - 2) : saved;
  const finish = copy => copy.trim() + (hasFooter ? "\n\n" + footer : "");
  if (tag) {
    const headingEnd = body.indexOf("\n\n");
    if (headingEnd < 0) return null;
    const heading = body.slice(0, headingEnd).replace(/(?:^|\s)#[\p{L}\p{N}_]+/gu,
      match => !tag[1] || match.trim().toLowerCase() === tag[1].toLowerCase() ? "" : match);
    return finish(heading.trim() + body.slice(headingEnd));
  }
  const link = target.match(/^(?:эту )?ссылку(?: из текста| в тексте)?(?:\s+(https?:\/\/\S+)|\s+со слов\s+[«"]?([^«»"\n]+?)[»"]?)?$/iu);
  if (!link) return null;
  const matches = [...body.matchAll(inlineMarkup)].filter(m => m[2]);
  const wanted = link[1] || link[2];
  if (!wanted && (matches.length !== 1 || urlsIn(body).length !== 1)) return null;
  const selected = matches.filter(m => !wanted || m[2] === wanted || m[1].toLowerCase() === wanted.toLowerCase());
  if (!selected.length) return null;
  const offsets = new Set(selected.map(m => m.index));
  return finish(body.replace(inlineMarkup, (whole, label, _url, _bold, at) => offsets.has(at) ? label : whole));
}

export function validateRevision(text, source) {
  const allowed = new Set(urlsIn(source));
  if (urlsIn(text).some(url => !allowed.has(url))) throw new Error("EDITORIAL_LINK");
  const names = new Set((source.match(mention) ?? []).map(name => name.toLowerCase()));
  if ((text.match(mention) ?? []).some(name => !names.has(name.toLowerCase()))) throw new Error("EDITORIAL_LINK");
  if (!text.trim() || telegramMessage(text).text.length > 4096) throw new Error("DEEPSEEK_FORMAT");
  return text;
}

export function needsEntryNote(brief) {
  if (postRubric(brief) !== "статистика" || !/один въезд|однократн|одну поездку/iu.test(brief)) return false;
  return !/мультивиз|многократн|услови[яй] выдачи|поручительств|verpflichtungserkl|только (?:личн\p{L}* )?истори|(?:убери|убрать|без|перепиши|сократи|измени|не надо|не добавляй) (?:\p{L}+ ){0,2}(?:поясн|справк|разбор|правил|совет|абзац про въезд)/iu.test(brief);
}

const entryNote = "**А если захочется приехать ещё раз?**\n\nПосмотрите на [число въездов в визе](https://www.eeas.europa.eu/sites/default/files/documents/Frequently%20Asked%20Questions-en1.pdf). Отметка 01 означает один въезд в Шенгенскую зону, а MULT — многократный. Если у вас стоит 01 и вы уже выехали из Шенгена, вернуться по этой визе не получится, даже если до конца её действия ещё несколько дней.";

export function editableCopy(saved) {
  const body = saved.endsWith("\n\n" + footer) ? saved.slice(0, -footer.length - 2) : saved;
  return body.replace("\n\n" + entryNote, "");
}

export function groundCopy(body, brief) {
  const rubric = postRubric(brief);
  if (rubric === "статистика") {
    // A present-tense scene is a claim about the author, even when used just for colour.
    body = body.replace(/(?:^|(?<=[.!?]) +)(?:(?:а )?теперь |сейчас |вот )?(?:я )?(сижу|перечитываю|держу в руках|открываю конверт)[^.!?\n]*[.!?]?/gimu,
      (sentence, action) => brief.toLowerCase().includes(action.toLowerCase()) ? sentence : "");
  } else if (rubric === "вопросответ") {
    // A retelling in the brief does not authorize a verbatim quotation from the reader.
    body = body.replace(/^«([^»\n]{18,})»[.!?]?\s*(?=\S)/u,
      (quotation, words) => brief.includes(words) ? quotation : "");
  }
  return body.trim();
}

export function composePost(answer, source, brief = source) {
  if (typeof answer.title !== "string" || typeof answer.text !== "string") throw new Error("DEEPSEEK_FORMAT");
  const title = answer.title.trim().replace(knownTags, "").trim();
  const lines = answer.text.trim().replaceAll("\r\n", "\n").split("\n").map(line => line.trim());
  // A revision may echo the application's previous signature. Remove only trailing signature lines.
  while (lines.length && (!lines.at(-1) || knownFooter.test(lines.at(-1)))) lines.pop();
  if (lines[0] === title) lines.shift();
  let body = groundCopy(lines.join("\n"), brief)
    .replace(/(?:^|(?<=[.!?]) +)(?:время|цены|расписание)[^.!?\n]{0,70}?(?:мы|я) (?:их |это )?не проверял[аи](?!\p{L})[^.!?\n]*[.!?]?/gimu, "")
    .replace(/\n{3,}/g, "\n\n").trim();
  if (!title || title.includes("\n") || !body || /\*\*|#(?:статистика|реальныйслучай|вопросответ)/u.test(title) ||
      /#(?:статистика|реальныйслучай|вопросответ)(?![\p{L}\p{N}_])/u.test(body)) throw new Error("DEEPSEEK_FORMAT");

  const allowed = new Set(urlsIn(source));
  for (const url of urlsIn(title + "\n" + body)) {
    if (!allowed.has(url)) throw new Error("EDITORIAL_LINK");
  }
  // Public account names inside the post must also come from the owner's brief.
  const allowedMentions = new Set((source.match(mention) ?? []).map(name => name.toLowerCase()));
  const mentions = (title + "\n" + body).match(mention) ?? [];
  if (mentions.some(name => !allowedMentions.has(name.toLowerCase()))) throw new Error("EDITORIAL_LINK");

  if (needsEntryNote(brief)) {
    // The brief establishes an individual result, not the applicant's legal eligibility.
    // Add only the reviewed definition here. A request about the rules takes the normal sourced path.
    if (/визов\p{L}*\s+истори|еврокомисси|поручительств|verpflichtungserklärung|мультивиз|\bMULT\b|число въездов на наклейке|повторно въехать|для многократн/iu.test(body))
      throw new Error("EDITORIAL_CASE");
    const blocks = body.split(/\n\s*\n/u);
    const last = blocks.at(-1);
    const noteAt = blocks.length > 1 && last.endsWith("?") ? blocks.length - 1 : blocks.length;
    blocks.splice(noteAt, 0, entryNote);
    body = blocks.join("\n\n");
  }
  let heading = title;
  const rubric = postRubric(brief);
  if (rubric === "статистика") heading = "#статистика\n" + title;
  else if (tags.has(rubric)) heading += " #" + rubric;
  const post = heading + "\n\n" + body + "\n\n" + footer;
  if (telegramMessage(post).text.length > 4096) throw new Error("DEEPSEEK_FORMAT");
  return post;
}

// Store the copy with link targets so /draft and retries reproduce exactly the same formatting.
// JS offsets count UTF-16 code units, as required by the Telegram Bot API.
export function telegramMessage(saved) {
  if (!saved.endsWith("\n\n" + footer)) return {text: saved};
  const entities = [];
  let text = "";
  let cursor = 0;
  for (const match of saved.matchAll(inlineMarkup)) {
    text += saved.slice(cursor, match.index);
    const label = match[1] ?? match[3];
    entities.push(match[2] ? {type: "text_link", offset: text.length, length: label.length, url: match[2]}
      : {type: "bold", offset: text.length, length: label.length});
    text += label;
    cursor = match.index + match[0].length;
  }
  text += saved.slice(cursor);
  const footerAt = text.length - footer.length;
  const headingAt = text.startsWith("#статистика\n") ? "#статистика\n".length : 0;
  const heading = text.slice(headingAt, text.indexOf("\n\n")).replace(/ #(?:реальныйслучай|вопросответ)$/u, "");
  entities.push({type: "bold", offset: headingAt, length: heading.length});
  const beforeFooter = text.slice(0, footerAt);
  for (const m of beforeFooter.matchAll(/#[\p{L}\p{N}_]+|https?:\/\/[^\s<>\[\]()]+/gu)) {
    if (entities.some(e => e.type === "text_link" && m.index >= e.offset && m.index < e.offset + e.length)) continue;
    const isTag = m[0].startsWith("#");
    const length = isTag ? m[0].length : m[0].replace(/[.,;:!?»”]+$/u, "").length;
    entities.push({type: isTag ? "hashtag" : "url", offset: m.index, length});
  }
  for (const line of [contactLine, channelLine]) {
    const at = text.lastIndexOf(line);
    const name = line === contactLine ? contact : channel;
    entities.push({type: "italic", offset: at, length: line.length});
    entities.push({type: "text_link", offset: at + line.indexOf(name), length: name.length,
      url: "https://t.me/" + name.slice(1)});
  }
  entities.sort((a, b) => a.offset - b.offset || b.length - a.length);
  return {text, entities};
}
