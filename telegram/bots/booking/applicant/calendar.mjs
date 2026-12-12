import { cities } from "../../../../supabase/functions/booking-telegram/cities.mjs";
import { validDate, validTime } from "../slot-time.mjs";

export const appointmentType = subcategory => subcategory.startsWith("PRIME TIME (") ? "prime-time" : "standard";

const eventFields = new Set(["scope","route","city","category","subcategory","appointmentType","date","time","places","available","checkedAt"]);
export function hasOnlyFields(value, fields) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(key => fields.has(key));
}

// Reject unexpected identity fields even if the producer labels the observation as shared.
export async function publishCalendarEvent(sql, environment, event, current = new Date()) {
  if (!["live","sandbox"].includes(environment) || !hasOnlyFields(event, eventFields) ||
      event.scope !== "shared" || event.route !== "fr_vfs" ||
      !Object.hasOwn(cities,event.city) || typeof event.category !== "string" ||
      typeof event.subcategory !== "string" || event.appointmentType !== appointmentType(event.subcategory) ||
      !validDate(event.date) || (event.time != null && !validTime(event.time)) ||
      (event.places != null && (!Number.isSafeInteger(event.places) || event.places < 0 || (event.available && !event.places))) ||
      typeof event.available !== "boolean" || typeof event.checkedAt !== "string" || !/(Z|[+-]\d{2}:\d{2})$/i.test(event.checkedAt) ||
      !Number.isFinite(Date.parse(event.checkedAt)) || Date.parse(event.checkedAt) > +current)
    throw new Error("Некорректное наблюдение общего календаря VFS.");
  const [stored] = await sql`select booking_calendar.publish_france_slot(${environment === "sandbox"},${event.city},
    ${event.category},${event.subcategory},
    ${event.date},${event.time ?? null},${event.available ? event.places ?? null : null},${event.available},${event.checkedAt}) as changed`;
  return stored.changed;
}

export async function consumeCalendar({sql,calendar,environment,signal,now = () => new Date()}) {
  if (calendar?.environment !== environment || typeof calendar.events !== "function")
    throw new Error("Проверьте источник календаря и его рабочий или тестовый режим.");
  for await (const event of await calendar.events({signal})) {
    if (signal.aborted) break;
    await publishCalendarEvent(sql, environment, event, now());
  }
}
