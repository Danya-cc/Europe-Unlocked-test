const dayFormat = new Intl.DateTimeFormat("ru", {
  day: "numeric",
  month: "long",
  timeZone: "Europe/Moscow",
});

function dateLabel(iso, year) {
  const label = dayFormat.format(new Date(iso + "T12:00:00Z"));
  return iso.startsWith(year + "-") ? label : label + " " + iso.slice(0,4);
}

export function categoryLabel(category) {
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

export function appointmentSchedule(days, year, budget) {
  const sorted = [...days.keys()].sort();
  const lines = [];
  let length = 0;
  for (const [index, iso] of sorted.entries()) {
    const times = [...days.get(iso)].sort();
    const visible = times.slice(0,12);
    const extra = times.length > visible.length ? " +" + (times.length - visible.length) : "";
    const hours = times.length ? " · " + visible.join(", ") + extra : "";
    const line = "<b>" + dateLabel(iso,year) + "</b>" + hours;
    if (length + line.length + 1 > budget - 32) {
      lines.push("Ещё дат: " + (sorted.length-index));
      break;
    }
    lines.push(line);
    length += line.length + 1;
  }
  return lines.join("\n");
}
