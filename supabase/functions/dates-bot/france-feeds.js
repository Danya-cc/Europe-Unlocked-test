import { appointmentSchedule, closedSummary, observedTime } from "./date-card.js";
import { isDeepStrictEqual } from "node:util";

export const channels = ["vfschecker", "vfsradar"];
export const freshMs = 5 * 60_000;
export const mergeMs = 2 * 60_000;
const dayMs = 86_400_000;
const cityForms = new Map(Object.entries({
  "Москве":"Москва", "Санкт-Петербурге":"Санкт-Петербург", "Екатеринбурге":"Екатеринбург",
  "Владивостоке":"Владивосток", "Иркутске":"Иркутск", "Казани":"Казань",
  "Калининграде":"Калининград", "Краснодаре":"Краснодар", "Красноярске":"Красноярск",
  "Нижнем Новгороде":"Нижний Новгород", "Новосибирске":"Новосибирск", "Омске":"Омск",
  "Перми":"Пермь", "Ростове-на-Дону":"Ростов-на-Дону", "Самаре":"Самара", "Саратове":"Саратов",
  "Уфе":"Уфа", "Хабаровске":"Хабаровск", "Архангельске":"Архангельск",
  "Воронеже":"Воронеж", "Смоленске":"Смоленск", "Тюмени":"Тюмень"
}));

function franceCategory(label) {
  const name = String(label).replace(/^🌍\s*/, "").trim().replace(/\s+/g, " ");
  if (/^(?:short stay )?all kind of other short stay visas$/i.test(name)) return "standard";
  if (/^prime time(?:\s*\(\s*\d+(?:[.,]\d+)?\s*euros?\s*\))?\s+short stay all kind of other short stay visas$/i.test(name) || /^prime time$/i.test(name)) return "prime_time";
  return null;
}

function plain(html) {
  return html.replace(/<br\b[^>]*>/gi,"\n").replace(/<[^>]+>/g,"")
    .replace(/&#(\d+);/g, (_, n) => Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : "")
    .replace(/&nbsp;/g," ").replace(/&amp;/g,"&").replace(/&quot;/g,'"');
}

function dateMap(text) {
  const slots = {};
  const dates = [...text.matchAll(/\b(\d{4}-\d\d-\d\d|\d\d\/\d\d\/\d{4})\b/g)];
  for (const [index, match] of dates.entries()) {
    const key = match[1].includes("/") ? match[1].split("/").reverse().join("-") : match[1];
    const day = Date.parse(key + "T00:00:00Z");
    if (!Number.isFinite(day) || new Date(day).toISOString().slice(0,10) !== key) continue;
    const tail = text.slice(match.index + match[0].length, dates[index + 1]?.index);
    slots[key] = [...new Set(tail.match(/\b(?:[01]\d|2[0-3]):[0-5]\d\b/g) ?? [])].sort();
  }
  return slots;
}

function checkerClock(time, previous) {
  const [h,m] = time.split(":").map(Number);
  // Checker timestamps describe the minute in Moscow, including across midnight.
  const date = new Date(previous + 3 * 3_600_000);
  date.setUTCHours(h,m,0,0);
  const at = date.getTime() - 3 * 3_600_000;
  return at < Math.floor(previous/60_000)*60_000 ? at + dayMs : Math.max(previous,at);
}

function checker(lines, published) {
  const [city,label,opening,...rest] = lines;
  if (!/^(?:(?:\d{1,2}:\d\d):?\s*)?появились\s*:/iu.test(opening ?? "")) return;
  const body = [opening.replace(/^.*?появились\s*:/iu,""),...rest].join("\n").split(/(?:Сайт визового центра|Поддержать бота)/iu)[0];
  const [first,...changes] = body.split(/(?=^UPD\()/im);
  let slots = dateMap(first);
  const confirmed = Object.fromEntries(Object.keys(slots).map(day=>[day,published]));
  const seen = new Set(Object.keys(slots));
  let at = published;
  for (const change of changes) {
    const m = change.match(/^UPD\((\d{1,2}:\d\d)\):\s*([\s\S]*)/i);
    if (!m) continue;
    const next = dateMap(m[2]);
    const removed = /^пропали/iu.test(m[2]);
    if (/^закончились/iu.test(m[2])) slots = {};
    else if (removed) for (const day of Object.keys(next)) delete slots[day];
    else if (Object.keys(next).length) {
      slots = /^появились/iu.test(m[2]) ? {...slots,...next} : next;
    } else continue;
    for (const day of Object.keys(next)) seen.add(day);
    at = checkerClock(m[1],at);
    if (!removed) for (const day of Object.keys(next)) confirmed[day] = at;
  }
  // Removing one day does not refresh the other days in an old announcement.
  const older = Object.fromEntries(Object.keys(slots).filter(day=>confirmed[day]<at).map(day=>[day,confirmed[day]]));
  return {city,label,slots,seen:[...seen],at,updated:changes.length>0,...(Object.keys(older).length ? {older} : {})};
}

function radar(lines, published) {
  const city = lines[0]?.match(/^(?:⚡\uFE0F?\s*)?Новые места в(?:о)? (.+?)\s*[!！.]?$/u)?.[1]?.trim();
  const label = lines.find(s=>s.startsWith("Тип:"))?.slice(4).trim();
  const start = lines.findIndex(s=>/^Даты\s*:/iu.test(s));
  if (!city || !label || start < 0) return;
  const slots = dateMap(lines.slice(start).filter(s=>/\d\d\/\d\d\/\d{4}/.test(s)).join("\n"));
  return {city:cityForms.get(city) ?? city,label,slots,seen:Object.keys(slots),at:published};
}

export function parseFeed(channel, html) {
  if (!channels.includes(channel)) throw new Error("Unknown feed");
  const blocks = html.split('data-post="' + channel + '/').slice(1);
  if (!blocks.length) throw new Error("Telegram feed not readable: " + channel);
  const posts = [], ids = [];
  for (const block of blocks) {
    const id = Number(block.match(/^(\d+)"/)?.[1]);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    ids.push(id);
    const published = Date.parse(block.match(/<time\b[^>]*datetime="([^"]+)"/)?.[1]);
    const body = block.match(/<div class="[^"]*\btgme_widget_message_text\b[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
    if (!body || !Number.isFinite(published)) continue;
    const lines = plain(body).split("\n").map(s=>s.trim()).filter(Boolean);
    const post = channel === "vfschecker" ? checker(lines,published) : radar(lines,published);
    if (!post?.seen.length || !/^[\p{L}][\p{L}\s.'’–-]{0,64}$/u.test(post.city) || !post.label || post.label.length > 120) continue;
    // Both feeds omit the destination in routine alerts. Skip unfamiliar formats.
    const category = franceCategory(post.label);
    if (!category) continue;
    posts.push({source:channel,id,published,at:post.at,updated:Boolean(post.updated),city:post.city,category,slots:post.slots,seen:post.seen.sort(),
      ...(post.older ? {older:post.older} : {})});
  }
  if (!ids.length) throw new Error("Missing post identifiers: " + channel);
  return {posts,first:Math.min(...ids),last:Math.max(...ids)};
}

export async function readFeed(channel, lastId, now, request = fetch) {
  const posts = new Map();
  let before = "", newest = 0;
  // Read overlapping pages after bursts so edits of recent messages stay visible.
  for (let page=0; page<12; page++) {
    const url = "https://t.me/s/" + channel + (before ? "?before=" + before : "");
    const response = await request(url,{signal:AbortSignal.timeout(6500),
      headers:{"User-Agent":"EuropeUnlockedDates/1.0", "Cache-Control":"no-cache"}});
    if (!response.ok) throw new Error(channel + " HTTP " + response.status);
    const data = parseFeed(channel,await response.text());
    newest = Math.max(newest,data.last);
    for (const post of data.posts) posts.set(post.id,post);
    const coversRecent = data.posts.some(p=>now-p.published > 30*60_000);
    if ((!lastId || data.first<=lastId) && (coversRecent || !lastId)) break;
    if (data.first<=1 || before === data.first) break;
    before = data.first;
  }
  return {posts:[...posts.values()],last:newest};
}

export function groupPosts(groups, posts, since, now) {
  const changed = new Set();
  const known = new Map();
  for (const group of groups) for (const key of Object.keys(group.posts)) known.set(key,group);
  for (const p of [...posts].sort((a,b)=>a.published-b.published || a.id-b.id)) {
    const key = p.source + "/" + p.id;
    let group = known.get(key);
    if (p.at > now + 60_000) continue;
    if (!group) {
      if (p.at < since[p.source] || now-p.at > freshMs) continue;
      // Repeated announcements of an open date can arrive under a new message id.
      group = groups.filter(g=>g.city===p.city && g.category===p.category &&
        Math.abs(g.started-p.published)<=mergeMs &&
        (!Object.values(g.posts).some(q=>q.source===p.source) ||
         Object.values(g.posts).some(q=>q.source===p.source && Object.keys(q.slots).some(d=>d in p.slots))))
        .sort((a,b)=>Math.abs(a.started-p.published)-Math.abs(b.started-p.published))[0];
      if (!group) {
        group = {id:key,city:p.city,category:p.category,started:p.published,posts:{}};
        groups.push(group);
      }
      known.set(key,group);
    }
    const previous = group.posts[key];
    if (previous && (p.at < previous.at || isDeepStrictEqual(p,previous))) continue;
    group.posts[key] = p;
    changed.add(group);
  }
  return [...changed];
}

function htmlText(value) {
  return value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
}

const sourceNames = new Map([["vfschecker","VFS Checker"],["vfsradar","VFS Radar"]]);
const categoryLabels = new Map([
  ["standard","Краткосрочная виза · Обычная подача"],
  ["prime_time","Краткосрочная виза · Prime Time"]
]);

// Appointment dates and times belong to the local visa centre.
const offsets = new Map([
  ["Калининград",2],["Самара",4],["Саратов",4],["Екатеринбург",5],["Пермь",5],
  ["Тюмень",5],["Уфа",5],["Омск",6],["Красноярск",7],["Новосибирск",7],
  ["Иркутск",8],["Хабаровск",10],["Владивосток",10]
]);

export function renderGroup(group, now, freshOnly = false) {
  const posts = Object.values(group.posts).sort((a,b)=>
    Math.floor(a.at/60_000)-Math.floor(b.at/60_000) || Number(a.updated)-Number(b.updated) || a.at-b.at || a.id-b.id);
  const dates = new Map();
  const local = new Date((now ?? posts.at(-1).at) + (offsets.get(group.city) ?? 3)*3600000).toISOString();
  const today = local.slice(0,10);
  const clock = local.slice(11,16);
  for (const p of posts) {
    // A feed closing a date only overrides older observations of that date.
    for (const day of p.seen) {
      if (!(day in p.slots)) {
        dates.delete(day);
        continue;
      }
      if (day < today || (freshOnly && now-(p.older?.[day] ?? p.at) > freshMs)) continue;
      const times = p.slots[day];
      const remaining = day===today ? times.filter(time=>time>clock) : times;
      if (times.length && !remaining.length) dates.delete(day);
      else if (p.source==="vfschecker" || !dates.has(day)) dates.set(day,new Set(remaining));
    }
  }
  const category = categoryLabels.get(group.category) ?? group.category;
  const header = "🇫🇷 <b>Франция · " + htmlText(group.city) + "</b>\nVFS Global · " + htmlText(category);
  const at = posts.at(-1).at;
  if (!dates.size) {
    return {body:closedSummary(htmlText(group.city),posts.flatMap(p=>p.seen),group.category==="prime_time"),at,open:false};
  }
  const sources = new Map(posts.map(p=>[p.source,p.id]));
  const links = [...sources].map(([source,id])=>
    '<a href="https://t.me/' + source + '/' + id + '">' + sourceNames.get(source) + '</a>');
  const footer = "По данным " + links.join(" и ") + " на " + observedTime(at) + ".\n<i>Europe Unlocked · Свободные даты</i>";
  const schedule = appointmentSchedule(dates, at, 4096-header.length-footer.length-4);
  const body = [header,schedule,footer].join("\n\n");
  return {body,at,open:dates.size>0};
}
