const zone = "Europe/Moscow";
const dayFormat = new Intl.DateTimeFormat("ru", {day:"numeric", month:"long", timeZone:zone});
const weekday = new Intl.DateTimeFormat("ru", {weekday:"long", timeZone:zone});
const year = new Intl.DateTimeFormat("ru", {year:"numeric", timeZone:zone});
const time = new Intl.DateTimeFormat("ru", {hour:"2-digit", minute:"2-digit", timeZone:zone});
const months = ["январе","феврале","марте","апреле","мае","июне","июле","августе","сентябре","октябре","ноябре","декабре"];

export function observedTime(at) {
  return dayFormat.format(at) + ", " + time.format(at) + " мск";
}

function appointmentTimes(times) {
  const limit = 12;
  const sorted = [...times].sort();
  const visible = sorted.slice(0, limit).join(" · ");
  return sorted.length > limit ? visible + "\nЕщё вариантов времени: " + (sorted.length-limit) : visible;
}

export function closedSummary(city, seen, primeTime) {
  const days = [...new Set(seen)].sort();
  const labels = days.slice(0,3).map(day=>dayFormat.format(new Date(day+"T12:00:00Z")));
  const suffix = days.length>3 ? " и ещё " + (days.length-3) : "";
  return "🇫🇷 <b>" + city + " · Запись закрыта</b>\n" +
    (primeTime ? "Prime Time" : "Обычная подача") + " · " + labels.join(", ") + suffix;
}

export function appointmentSchedule(days, observed, budget) {
  const [first, ...others] = [...days.keys()].sort();
  if (!first) throw new Error("An appointment schedule requires an available date");
  const observedYear = year.format(observed);
  const yearSuffix = iso => iso.slice(0,4) === observedYear ? "" : " " + iso.slice(0,4);
  const firstDate = new Date(first + "T12:00:00Z");
  const firstLabel = dayFormat.format(firstDate) + yearSuffix(first) + ", " + weekday.format(firstDate);
  const firstTimes = appointmentTimes(days.get(first));
  let body = "<b>Ближайшая подача</b>\n<b>" + firstLabel + "</b>\n" +
    (firstTimes || "Часы приёма пока не указаны.");
  let previousMonth = "";
  for (const [i, iso] of others.entries()) {
    const date = new Date(iso + "T12:00:00Z");
    const month = iso.slice(0,7);
    const heading = month === previousMonth ? "" :
      "\n\n<b>Другие даты в " + months[date.getUTCMonth()] + yearSuffix(iso) + "</b>";
    const hours = appointmentTimes(days.get(iso));
    const line = "\n" + dayFormat.format(date) + " · " + weekday.format(date) + (hours ? " · " + hours : "");
    if (body.length + heading.length + line.length > budget - 32) {
      body += "\nЕщё дат: " + (others.length-i) + ".";
      break;
    }
    body += heading + line;
    previousMonth = month;
  }
  return body;
}
