const dayFormat = new Intl.DateTimeFormat("ru", {
  day: "numeric",
  month: "long",
  timeZone: "Europe/Moscow",
});
const weekdayFormat = new Intl.DateTimeFormat("ru", {weekday:"long",timeZone:"Europe/Moscow"});
const availabilityNote = "Доступность мест может измениться. Актуальные даты и время можно проверить на сайте VFS Global.";

function dateLabel(iso, year) {
  const label = dayFormat.format(new Date(iso + "T12:00:00Z"));
  return iso.startsWith(year + "-") ? label : label + " " + iso.slice(0,4);
}

function categoryLabel(category) {
  return category === "prime_time" ? "Prime Time" : "Обычная подача";
}

export function wasOpenCard(body) {
  // Recognize closing text already stored by previous releases.
  return Boolean(body) && !body.includes(" · Запись закрыта</b>") &&
    !body.includes("<b>Места на эти даты закончились</b>");
}

export function closedSummary(city, seen, category, year) {
  const days = [...new Set(seen)].sort();
  const labels = days.slice(0,2).map(day=>dateLabel(day,year));
  const suffix = days.length>2 ? " и ещё " + (days.length-2) : "";
  const type = category === "prime_time" ? " · Prime Time" : "";
  return "🇫🇷 <b>" + city + " · Запись закрыта</b>" + type + " · " + labels.join(", ") + suffix;
}

function appointmentSchedule(days, year, budget) {
  const sorted = [...days.keys()].sort();
  const lines = [];
  let length = 0;
  for (const [index, iso] of sorted.entries()) {
    const times = [...days.get(iso)].sort();
    const visible = times.slice(0,12);
    const extra = times.length > visible.length ? " +" + (times.length - visible.length) : "";
    const hours = times.length ? " · " + visible.join(", ") + extra : "";
    const weekday = weekdayFormat.format(new Date(iso + "T12:00:00Z"));
    const line = "• <b>" + dateLabel(iso,year) + ", " + weekday + "</b>" + hours;
    if (length + line.length + 1 > budget - 32) {
      lines.push("Ещё дат: " + (sorted.length-index));
      break;
    }
    lines.push(line);
    length += line.length + 1;
  }
  return lines.join("\n");
}

export function openCard(city, category, days, year) {
  const header = [
    "🇫🇷 <b>Появились места на визу во Францию</b>",
    "📍 " + city + " · " + categoryLabel(category),
    "📅 <b>Даты подачи</b>",
  ].join("\n\n");
  const schedule = appointmentSchedule(days,year,4096-header.length-availabilityNote.length-3);
  return header + "\n" + schedule + "\n\n" + availabilityNote;
}
