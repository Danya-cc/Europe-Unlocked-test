import { cities } from "../../../../supabase/functions/booking-telegram/cities.mjs";
import { createBookingService, freshCheck, searchPeriodOpen, validDate } from "../service.mjs";
import { createStore } from "../store.mjs";
import { applicantStorage } from "./api.mjs";

// The trusted operator sends an actual appointment time, including capacity and the
// exact VFS menu labels. A nearest-date hint cannot enter the booking flow.
export function intakeDispatcher({ sql, profileKey, bookingKey, operator, deliver, now = () => new Date() }) {
  if (!["live", "sandbox"].includes(operator?.environment) || typeof operator.book !== "function" ||
      typeof deliver !== "function") throw new Error("Нужен настроенный оператор записи и получатель подтверждений.");
  const testOnly = operator.environment === "sandbox";
  const profiles = applicantStorage(sql, profileKey);
  const store = createStore(sql, bookingKey);

  async function applicants(requestId) {
    return (await profiles.readReadyRequest(requestId, {testOnly})).applicants;
  }

  function recipient(row) {
    return (_owner, bytes, receipt) => deliver(row.owner_id, bytes, {
      requestId:row.id, reference:receipt.reference, city:receipt.slot.city, date:receipt.slot.date, time:receipt.slot.time,
    });
  }

  async function recover() {
    const pending = await sql`select r.id::text, r.owner_id::text, a.id as booking_id, a.revision, a.status
      from booking_intake.profile_handoff r
      join booking_private.applications a on a.owner_id='fr-intake:' || r.id::text and a.request_key='fr_vfs'
      where r.profiles_test_only=${testOnly} and a.status in ('attempting','confirmed','delivering')`;
    for (const row of pending) {
      const service = createBookingService({store, deliver:recipient(row), now});
      const owner = "fr-intake:" + row.id;
      if (row.status === "confirmed") {
        try { await service.send(owner, row.booking_id, row.revision); }
        catch (error) { if (error.status !== 409) throw error; }
      } else {
        await service.tick(owner);
      }
    }
  }

  async function searches() {
    const rows = await sql`select r.id::text as "requestId", r.route, r.cities, r.category, r.subcategory, r.people,
        r.date_from::text as "dateFrom", r.date_to::text as "dateTo", to_char(r.time_from,'HH24:MI') as "timeFrom",
        to_char(r.time_to,'HH24:MI') as "timeTo"
      from booking_intake.profile_handoff r left join booking_private.applications a
        on a.owner_id='fr-intake:' || r.id::text and a.request_key='fr_vfs'
      where r.profiles_test_only=${testOnly} and (a.id is null or a.status='searching')
        and r.date_to >= (${now().toISOString()}::timestamptz at time zone 'UTC')::date - 1
      order by r.profiles_ready_at, r.id`;
    return rows.filter(row => searchPeriodOpen(row, now()));
  }

  async function onSlot(requestId, offer) {
    if (typeof offer?.subcategory !== "string") return;
    const expectedType = offer.subcategory.startsWith("PRIME TIME (") ? "prime-time" : "standard";
    if (offer.route !== "fr_vfs" || offer.appointmentType !== expectedType ||
        (offer.requestId !== undefined && String(offer.requestId) !== requestId) ||
        !Object.hasOwn(cities, offer.city) || !validDate(offer.date) ||
        typeof offer.time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(offer.time) ||
        !Number.isSafeInteger(offer.places) || offer.places < 1 ||
        typeof offer.category !== "string" ||
        typeof offer.checkedAt !== "string" || !/(Z|[+-]\d{2}:\d{2})$/i.test(offer.checkedAt) ||
        !freshCheck(offer.checkedAt, now())) return;

    const [row] = await sql`select r.id::text, r.owner_id::text, r.people, r.cities,
        r.date_from::text, r.date_to::text, to_char(r.time_from,'HH24:MI') as time_from,
        to_char(r.time_to,'HH24:MI') as time_to
      from booking_intake.profile_handoff r
      where r.id=${requestId} and r.profiles_test_only=${testOnly} and r.route='fr_vfs' and ${offer.city}=any(r.cities)
        and r.category=${offer.category} and r.subcategory=${offer.subcategory}
        and ${offer.date}::date between r.date_from and r.date_to
        and ${offer.time}::time between r.time_from and r.time_to and r.people<=${offer.places}
        and (${offer.date}::date + ${offer.time}::time) at time zone ${cities[offer.city].zone} >= ${now().toISOString()}::timestamptz`;
    if (!row) return;
    const slotCategory = JSON.stringify([operator.environment, offer.category, offer.subcategory]);
    const slot = {city:offer.city, date:offer.date, time:offer.time, places:offer.places, category:slotCategory};
    const snapshot = {city:offer.city, category:slotCategory, checkedAt:offer.checkedAt, slots:[slot], complete:false};
    // The customer's request has its own store namespace, isolated from the owner's cabinet.
    const owner = "fr-intake:" + row.id;
    const criteria = {
      intakeRequestId:row.id, cities:row.cities, visaCategory:offer.category, visaSubcategory:offer.subcategory,
      slotCategory, people:row.people, dateFrom:row.date_from, dateTo:row.date_to,
      timeFrom:row.time_from, timeTo:row.time_to, weekdays:[1,2,3,4,5,6,7], excludedDates:[], mode:"auto",
    };
    const record = await store.create(owner, criteria, "fr_vfs");
    if (record.status !== "searching") return record.status;
    const service = createBookingService({
      store:{...store, readFeed:async () => [snapshot]}, now,
      loadApplicants:() => applicants(row.id),
      provider:{book:async ({record:current, attemptKey}) => {
        const result = await operator.book({requestId:row.id, slot:{...offer}, applicants:current.criteria.applicants, attemptKey});
        if (result?.status !== "confirmed") return result;
        const verified = result.slot;
        if (verified?.route !== offer.route || verified.appointmentType !== offer.appointmentType ||
            verified.category !== offer.category || verified.subcategory !== offer.subcategory) return {status:"uncertain"};
        return {...result, slot:{...verified, category:slotCategory}};
      }},
      deliver:recipient(row),
    });
    const [updated] = await service.tick(owner);
    return updated.status;
  }
  return {searches, applicants, onSlot, recover};
}
