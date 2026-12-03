import { normalize, renderCards } from "./cards.mjs";
import { franceCategory } from "./france-audit.mjs";

const origin = "https://www.leafvisa.io";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maxAge = 20 * 60_000;
const zone = "Europe/Moscow";
export const almavivaCategories = ["Tourism - C","Tourism - C · Premium"];
const feeds = [
  {mission:"fra", slug:"franciya", sources:[
    {id:"vfs", operator:"VFS Global", city:"Москва", flag:"🇫🇷", destination:"во Францию", booking:"https://visa.vfsglobal.com/rus/ru/fra/book-an-appointment"},
  ]},
  {mission:"ita", slug:"italiya", sources:[
    {id:"vms", operator:"VMS", city:"Москва (Толмачевский)", flag:"🇮🇹", destination:"в Италию", booking:"https://italyvms.com/autoform/"},
    {id:"almaviva", operator:"Альмавива", city:"Москва", flag:"🇮🇹", destination:"в Италию", booking:"https://visa.almaviva-russia.ru/"},
  ]},
];

async function readPage(url) {
  const response = await fetch(url, {redirect:"error", signal:AbortSignal.timeout(8000),
    headers:{"User-Agent":"EuropeUnlockedDates/1.0 (Moscow draft monitor)", Accept:"text/html"}});
  if (!response.ok) throw new Error("HTTP " + response.status);
  const html = await response.text();
  const data = html.match(/<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!data) throw new Error("Изменился формат страницы");
  return JSON.parse(data[1]).props.pageProps;
}

function isFresh(timestamp, now, ageLimit) {
  return Number.isSafeInteger(timestamp) && timestamp <= now + 60_000 && timestamp >= now - ageLimit;
}

async function readSource(source, feed, rows, read, now) {
  const ageLimit = source.id === "vfs" ? 5 * 60_000 : maxAge;
  const matching = rows.filter(row => row.providerName === source.operator && row.city === source.city);
  if (matching.some(row => !["live","closed"].includes(row.phase))) throw new Error("Неизвестный статус раздачи");
  const live = matching.filter(row => row.phase === "live");
  const drafts = [];
  let stale = false;
  for (const row of new Map(live.map(row => [row.uuid,row])).values()) {
    if (!uuid.test(row.uuid)) throw new Error("Не удалось определить карточку");
    const url = origin + "/notifications/slot_drop/" + row.uuid;
    const page = await read(url);
    const v = page.view;
    const d = v?.direction;
    if (page.state !== "ok" || v?.uuid !== row.uuid || v.provider !== source.id ||
        d?.mission !== feed.mission || d.city !== source.city || d.category !== row.category ||
        typeof d.category !== "string" || !d.category.trim() || d.category.length > 160)
      throw new Error("Карточка не совпала с направлением");
    if (v.phase === "closed") continue;
    if (v.phase !== "live" || v.endedAt !== null || !Array.isArray(v.days)) throw new Error("Неизвестное состояние карточки");
    if (!isFresh(v.lastSeenAt, now, ageLimit)) { stale = true; continue; }
    const slots = [];
    const today = new Intl.DateTimeFormat("sv-SE",{timeZone:zone}).format(now);
    for (const day of v.days) {
      if (typeof day.available !== "boolean") throw new Error("Неизвестный статус даты");
      if (!day.available) continue;
      if (!isFresh(day.lastSeen,now,ageLimit)) { stale = true; continue; }
      if (!Array.isArray(day.times)) throw new Error("Неизвестный формат часов");
      if (day.date < today) continue;
      if (!day.times.length) slots.push({date:day.date});
      for (const time of day.times) {
        if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("Неизвестный формат времени");
        const startsAt = day.date + "T" + time + ":00+03:00";
        if (Date.parse(startsAt) >= now) slots.push({date:day.date,startsAt});
      }
    }
    if (!slots.length) continue;
    const observedAt = new Date(v.lastSeenAt);
    const data = normalize(slots,zone);
    const cards = renderCards([{...source, country:feed.mission, category:d.category,
      location:"в Москве", name:source.city, slots:data, url:source.booking, sourceCity:source.city}], observedAt);
    drafts.push({id:row.uuid, url, category:d.category, city:source.city,
      observedAt:observedAt.toISOString(), slots:data, cards});
  }
  return {provider:source.id, status:drafts.length ? "draft" : stale ? "stale" : "no_live_cards", drafts};
}

export async function collectMoscow(read = readPage, now = Date.now()) {
  const failed = (source,error) => ({provider:source.id,status:"error",drafts:[],
    detail:String(error.message ?? error).slice(0,200)});
  const reports = await Promise.all(feeds.map(async feed => {
    let rows;
    try {
      const page = await read(origin + "/razdachi-slotov/" + feed.slug + "/moskva");
      rows = page.summary?.rows;
      if (page.state !== "ok" || page.missionCode !== feed.mission || page.city?.slug !== "moskva" ||
          !Array.isArray(rows) || !rows.every(row => typeof row?.providerName === "string" && typeof row.city === "string"))
        throw new Error("Не удалось прочитать ленту Москвы");
    } catch (error) { return feed.sources.map(source => failed(source,error)); }
    return Promise.all(feed.sources.map(async source => {
      try {
        if (source.id !== "almaviva" && source.id !== "vfs") return await readSource(source,feed,rows,read,now);
        const france = source.id === "vfs";
        const categories = france ? ["standard","prime_time"] : almavivaCategories;
        const groups = await Promise.all(categories.map(async category => {
          try { return await readSource(source,feed,rows.filter(r=>(france ? franceCategory(r.category) : r.category) === category),read,now); }
          catch (error) { return failed(source,error); }
        }));
        const categoryStatuses = Object.fromEntries(groups.map((r,i)=>[categories[i],r.status]));
        const status = ["draft","error","stale","no_live_cards"].find(s=>groups.some(r=>r.status === s));
        return {provider:source.id, status, drafts:groups.flatMap(r=>r.drafts), categoryStatuses,
          detail:groups.find(r=>r.detail)?.detail};
      }
      catch (error) { return failed(source,error); }
    }));
  }));
  return reports.flat();
}
