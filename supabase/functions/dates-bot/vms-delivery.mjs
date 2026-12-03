import { addedSlots } from "./cards.mjs";
import { almavivaCategories } from "./leaf.mjs";
import { franceCategory } from "./france-audit.mjs";

const chatId = "-1005899788768";
const topicId = 6;
const botName = "Europe_Unlocked_Dates_bot";
const zone = "Europe/Moscow";
const maxAge = 20 * 60_000;
const formatDay = new Intl.DateTimeFormat("ru", {day:"numeric",month:"long",timeZone:zone});
const weekday = new Intl.DateTimeFormat("ru", {weekday:"long",timeZone:zone});
const calendarYear = new Intl.DateTimeFormat("ru", {year:"numeric",timeZone:zone});
const monthNames = ["январе","феврале","марте","апреле","мае","июне","июле","августе","сентябре","октябре","ноябре","декабре"];
const formatClock = new Intl.DateTimeFormat("ru", {hour:"2-digit",minute:"2-digit",timeZone:zone});
const vms = {provider:"vms", city:"Москва (Толмачевский)", category:"Turismo", label:"VMS · Туристическая виза",
  operator:"VMS", booking:"https://italyvms.com/autoform/", state:"vms_delivery_state", receipts:"vms_test_deliveries"};
export const almavivaRoutes = almavivaCategories.map(category => ({
  provider:"almaviva", city:"Москва", category, operator:"Almaviva",
  label:"Almaviva · Туристическая виза · " + (category.endsWith("Premium") ? "Premium" : "Обычная подача"),
  booking:"https://visa.almaviva-russia.ru/appointment", state:"almaviva_delivery_state", receipts:"almaviva_deliveries"
}));
export const franceRoutes = ["standard","prime_time"].map(category => ({
  provider:"vfs", city:"Москва", category, operator:"VFS",
  label:"VFS Global · Краткосрочная виза · " + (category === "prime_time" ? "Prime Time" : "Обычная подача"),
  booking:"https://visa.vfsglobal.com/rus/ru/fra/book-an-appointment",
  state:"france_delivery_state", receipts:"france_deliveries"
}));

export function vmsUpdate(preview, previous, now, route = vms) {
  const status = route.provider === "vms" ? preview.status : preview.category_statuses?.[route.category];
  if (!["draft","no_live_cards"].includes(status)) return null;
  const drafts = preview.drafts.filter(d => d.city === route.city &&
    (route.provider === "vfs" ? franceCategory(d.category) : d.category) === route.category);
  if (status === "draft" && !drafts.length) return null;
  const slots = new Map();
  let observed = now;
  for (const draft of drafts) {
    const at = Date.parse(draft.observedAt);
    if (!Number.isFinite(at) || now - at > maxAge || at > now + 60_000) return null;
    observed = Math.min(observed, at);
    for (const slot of draft.slots) slots.set(slot.date + "/" + slot.time, slot);
  }
  const current = [...slots.keys()].sort().map(k => slots.get(k));
  const added = addedSlots(current, previous);
  return {current, added, observed:new Date(observed)};
}

export function vmsCard(current, observed, route = vms) {
  const days = new Map();
  for (const {date,time} of current) {
    if (!days.has(date)) days.set(date, []);
    if (time) days.get(date).push(time);
  }
  const [first, ...others] = [...days.keys()].sort();
  const at = new Date(first + "T12:00:00Z");
  const thisYear = calendarYear.format(observed);
  const yearSuffix = date => date.slice(0,4) === thisYear ? "" : " " + date.slice(0,4);
  const firstLabel = formatDay.format(at) + yearSuffix(first) + ", " + weekday.format(at);
  const times = days.get(first).sort();
  const title = route.provider === "vfs" ? "🇫🇷 <b>Франция · Москва</b>" : "🇮🇹 <b>Италия · Москва</b>";
  const sections = [title + "\n" + route.label,
    "<b>Ближайшая подача</b>\n<b>" + firstLabel + "</b>"];
  if (times.length) {
    // Keep the card within Telegram's message limit even for a minute-by-minute calendar.
    const displayed = times.slice(0, 360);
    sections[1] += "\n" + displayed.join(" · ");
    if (displayed.length < times.length) sections[1] += "\nЕщё вариантов времени: " + (times.length - displayed.length);
  } else {
    sections[1] += "\nЧасы приёма пока не указаны.";
  }
  let previousMonth = "";
  for (const [index, date] of others.entries()) {
    const day = new Date(date + "T12:00:00Z");
    const month = date.slice(0,7);
    const heading = "<b>Другие даты в " + monthNames[day.getUTCMonth()] + yearSuffix(date) + "</b>";
    const line = formatDay.format(day) + " · " + weekday.format(day);
    if (sections.join("\n\n").length + heading.length + line.length > 3800) {
      sections.push("Ещё дат: " + (others.length - index) + ".");
      break;
    }
    if (month !== previousMonth) sections.push(heading);
    sections[sections.length - 1] += "\n" + line;
    previousMonth = month;
  }
  const source = "По данным Leaf Visa на " + formatDay.format(observed) + ", " + formatClock.format(observed) + " мск.";
  sections.push((times.length ? "Время московское.\n" : "") + source);
  return {text:sections.join("\n\n"), parse_mode:"HTML", reply_markup:{inline_keyboard:[
    [{text:"Открыть запись в " + route.operator,url:route.booking}]
  ]}};
}

async function deliverRoute(route, db, checkedAt, tokenFor, telegram) {
  const scoped = route.provider !== "vms";
  const scope = sql => scoped ? sql`category=${route.category}` : sql`singleton`;
  const receiptScope = sql => scoped ? sql`and category=${route.category}` : sql``;
  const claim = await db.begin(async tx => {
    const [state] = await tx`select enabled, slots, checked_at from posting.${tx(route.state)} where ${scope(tx)} for update`;
    if (!state?.enabled || state.checked_at && +state.checked_at >= +checkedAt) return;
    const [preview] = await tx`select status,drafts,category_statuses from posting.dates_source_previews where provider=${route.provider} and checked_at=${checkedAt}`;
    if (!preview) return;
    const update = vmsUpdate(preview,state.slots,Date.now(),route);
    if (!update) return;
    const [dest] = await tx`select chat_id,topic_id,bot_username from posting.dates_destination where singleton and test_message_id is not null`;
    if (String(dest?.chat_id) !== chatId || dest.topic_id !== topicId || dest.bot_username !== botName) return;
    const token = tokenFor(botName);
    if (!token) throw new Error("MISSING_DATES_TOKEN");
    await tx`update posting.${tx(route.state)} set checked_at=${checkedAt},slots=${tx.json(update.current)} where ${scope(tx)}`;
    if (!update.added.length) return;
    const card = vmsCard(update.current,update.observed,route);
    const receipt = {checked_at:checkedAt, observed_at:update.observed, status:"reserved", new_slots:update.added.length};
    if (scoped) receipt.category = route.category;
    await tx`insert into posting.${tx(route.receipts)} ${tx(receipt)}`;
    return {card,token,previous:state.slots};
  });
  if (!claim) return;
  let result;
  try {
    result = await telegram(claim.token,"sendMessage",{...claim.card,chat_id:chatId,message_thread_id:topicId});
  } catch (err) {
    // Telegram's explicit rejection permits retry. An ambiguous network result may already be delivered.
    const rejected = err instanceof Error && err.message.startsWith("sendMessage: ");
    await db.begin(async tx => {
      if (rejected) await tx`update posting.${tx(route.state)} set slots=${tx.json(claim.previous)} where ${scope(tx)} and checked_at=${checkedAt}`;
      await tx`update posting.${tx(route.receipts)} set status=${rejected ? "rejected":"unknown"} where checked_at=${checkedAt} ${receiptScope(tx)}`;
    });
    throw new Error(route.provider + (rejected ? "_TELEGRAM_REJECTED" : "_DELIVERY_UNCONFIRMED"));
  }
  const valid = String(result.chat?.id) === chatId && result.message_thread_id === topicId && result.is_topic_message && Number.isSafeInteger(result.message_id);
  await db`update posting.${db(route.receipts)} set status=${valid ? "sent":"unknown"},
    telegram_message_id=${result.message_id ?? null} where checked_at=${checkedAt} ${receiptScope(db)}`;
}

export async function deliverMoscow(db, checkedAt, tokenFor, telegram) {
  const results = await Promise.allSettled([vms,...almavivaRoutes,...franceRoutes].map(
    route => deliverRoute(route,db,checkedAt,tokenFor,telegram)));
  const failed = results.find(result=>result.status === "rejected");
  if (failed) throw failed.reason;
}
