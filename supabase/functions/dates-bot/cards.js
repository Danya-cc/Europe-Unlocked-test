// Input dates are local calendar dates. An optional instant must include its UTC offset.
export function instant(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value)))
    throw new Error("Invalid timestamp or missing UTC offset");
  return new Date(value);
}
const clock = (at, zone) => at.toLocaleTimeString("ru-RU", {timeZone:zone, hour:"2-digit", minute:"2-digit"});
const escape = s => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const countNames = ["", "", "двух", "трёх", "четырёх", "пяти", "шести", "семи", "восьми"];
const key = s => s.date + "/" + s.time;

export function normalize(slots, zone) {
  if (!Array.isArray(slots)) throw new Error("Full slot list required");
  const unique = new Map();
  for (const slot of slots) {
    const {date, places} = slot;
    const day = new Date(date + "T00:00:00Z");
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(+day) || day.toISOString().slice(0,10) !== date)
      throw new Error("Invalid appointment date");
    let time = "";
    if (slot.startsAt != null) {
      const at = instant(slot.startsAt);
      if (new Intl.DateTimeFormat("sv-SE",{timeZone:zone}).format(at) !== date) throw new Error("City date mismatch");
      time = clock(at,zone);
    }
    if (places != null && (!Number.isSafeInteger(places) || places < 1)) throw new Error("Invalid availability");
    const item = {date,time,places:places ?? null};
    if (unique.has(key(item)) && unique.get(key(item)).places !== item.places) throw new Error("Conflicting availability");
    unique.set(key(item),item);
  }
  return [...unique.values()].sort((a,b)=>key(a).localeCompare(key(b)));
}

export function addedSlots(now, previous) {
  const seen = new Set(previous.map(key));
  return now.filter(s=>!seen.has(key(s)));
}
function dateLines(slots) {
  const lines = [];
  let days = [], month = "";
  const flush = () => { if (days.length) lines.push(days.join(", ") + " " + month); days = []; };
  for (const s of slots) {
    const at = new Date(s.date + "T12:00:00Z");
    const label = at.toLocaleDateString("ru-RU",{timeZone:"UTC",day:"numeric",month:"long",year:"numeric"}).replace(/ г\.$/,"");
    const next = label.slice(label.indexOf(" ")+1);
    if (next !== month || s.time || s.places) flush();
    month = next;
    if (!s.time && !s.places) { days.push(String(at.getUTCDate())); continue; }
    const plural = new Intl.PluralRules("ru").select(s.places);
    const noun = {one:"место",few:"места",many:"мест"}[plural] ?? "мест";
    lines.push(label + (s.time ? " в " + s.time : "") + (s.places ? " · " + s.places + " " + noun : ""));
  }
  flush();
  return lines.join("\n");
}
function observedDateLines(slots) {
  const days = new Map();
  for (const {date,time} of slots) {
    if (!days.has(date)) days.set(date,[]);
    if (time) days.get(date).push(time);
  }
  return [...days].map(([date,times]) => {
    const label = new Date(date+"T12:00:00Z").toLocaleDateString("ru-RU", {day:"numeric",month:"long",year:"numeric",timeZone:"UTC"});
    return label + (times.length ? " · " + times.join(", ") : "");
  }).join("\n");
}
export function renderCards(rows, checkedAt) {
  const groups = new Map();
  for (const r of rows.filter(r=>r.slots.length)) {
    const id = JSON.stringify([r.country,r.operator,r.category,r.url]);
    if (!groups.has(id)) groups.set(id,[]);
    groups.get(id).push(r);
  }
  const cards = [];
  function render(group) {
    const first = group[0], one = group.length === 1;
    const title = first.flag + " Виза " + first.destination + " · " + (one ? "подача " + first.location : "запись в " + countNames[group.length] + " городах");
    const blocks = ["<b>" + escape(title) + "</b>"];
    if (group.some(r=>r.slots.some(s=>s.time))) blocks.push("Время приёма указано по месту подачи.");
    if (first.sourceCity) blocks.push(escape(first.sourceCity) + " · " + escape(first.operator) + " · " + escape(first.category));
    for (const row of group) blocks.push((one ? "" : "<b>" + escape(row.name) + "</b>\n") + (row.sourceCity ? observedDateLines(row.slots) : dateLines(row.slots)));
    const attribution = first.sourceCity ? "По данным Leaf Visa на " : escape(first.category) + " · " + escape(first.operator) + "\nПроверено ";
    blocks.push(attribution + checkedAt.toLocaleDateString("ru-RU",{timeZone:"Europe/Moscow"}) + " в " + clock(checkedAt,"Europe/Moscow") + " мск");
    const text = blocks.join("\n\n");
    if (text.length > 4096) {
      if (!one) { const cut = Math.ceil(group.length/2); render(group.slice(0,cut)); render(group.slice(cut)); }
      else { const cut = Math.ceil(first.slots.length/2); if (first.slots.length < 2) throw new Error("Card too long");
        render([{...first,slots:first.slots.slice(0,cut)}]); render([{...first,slots:first.slots.slice(cut)}]); }
      return;
    }
    cards.push({text,parse_mode:"HTML",reply_markup:{inline_keyboard:[[{text:"Открыть запись · " + first.operator,url:first.url}]]}});
  }
  for (const group of groups.values()) render(group);
  return cards;
}
