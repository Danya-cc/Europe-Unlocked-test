import { appointmentType, hasOnlyFields, publishCalendarEvent } from "./calendar.mjs";

const exportFields = new Set(["scope","city","category","subcategory","checkedAt","dates"]);
const slotFields = new Set(["date","time","places","available"]);

// One export covers one centre and one category/subcategory. A bare date is a hint.
export function importCalendar(sql, payload, environment = "sandbox") {
  return sql.begin(tx => publishExport(tx, payload, environment));
}

export async function publishExport(tx, payload, environment) {
  const { city, category, subcategory, checkedAt, dates } = payload ?? {};
  if (!hasOnlyFields(payload, exportFields) || ("scope" in payload && payload.scope !== "shared") ||
      !Array.isArray(dates) || ![city, category, subcategory, checkedAt].every(v => typeof v === "string" && v.length)) {
    throw new TypeError("Неверный формат выгрузки календаря.");
  }
  const shared = { scope: "shared", route: "fr_vfs", city, category, subcategory,
    appointmentType: appointmentType(subcategory), checkedAt };
  let changed = 0;
  for (const item of dates) {
    const slot = typeof item === "string" ? { date: item, available: true } : item;
    if (!hasOnlyFields(slot, slotFields) || typeof slot.available !== "boolean") throw new TypeError("Неверные поля наблюдения слота.");
    const { date, time, places, available } = slot;
    if (await publishCalendarEvent(tx, environment, { ...shared, date, time, places, available })) changed++;
  }
  return changed;
}
