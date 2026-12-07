import { cities } from "../../../../supabase/functions/booking-telegram/cities.mjs";
import { createBookingService, feedLifetime, freshCheck, searchPeriodOpen, validDate, validTime } from "../service.mjs";
import { createStore } from "../store.mjs";
import { applicantStorage } from "./api.mjs";
import { appointmentType } from "./calendar.mjs";

function reviewedResult(result, status, requestId, expected, slotCategory) {
  const verified = result?.slot;
  if (result?.status !== status || String(result.requestId) !== requestId || !Array.isArray(result.passports) ||
      !verified || !["route","appointmentType","category","subcategory","city","date","time"]
        .every(field => verified[field] === expected[field])) return null;
  // The final screen identifies the booked group. The calendar's remaining capacity may have changed.
  const {city,date,time} = verified;
  return {...result, slot:{city,date,time,places:result.passports.length,category:slotCategory}};
}

// The trusted operator sends an actual appointment time, including capacity and the
// exact VFS menu labels. A nearest-date hint cannot enter the booking flow.
export function intakeDispatcher({ sql, profileKey, bookingKey, operator, deliver, notifyReview, now = () => new Date() }) {
  if (!["live", "sandbox"].includes(operator?.environment) || typeof operator.prepare !== "function" ||
      typeof operator.readConfirmation !== "function" ||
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

  async function alertApplicant(row, record) {
    if (!notifyReview || record.status !== "needs_action" || !record.slot) return;
    const claimed = await sql`update booking_intake.requests r set review_notice_claimed_at=clock_timestamp()
      where r.id=${row.id} and r.owner_id=${row.owner_id} and r.review_notice_claimed_at is null
        and exists (select 1 from booking_private.applications a where a.id=${record.id} and a.status='needs_action')
      returning r.id`;
    if (!claimed.length) return;
    const {city,date,time} = record.slot;
    try {
      await notifyReview(row.owner_id, {requestId:row.id,city,date,time});
    } catch (error) {
      // Retry only a definite rejection. An ambiguous Telegram response may already have reached the applicant.
      if (error?.definitelyNotSent === true) await sql`update booking_intake.requests set review_notice_claimed_at=null where id=${row.id}`;
    }
  }

  async function recover() {
    const pending = await sql`select r.id::text, r.owner_id::text, a.id as booking_id, a.revision, a.status
      from booking_intake.profile_handoff r
      join booking_private.applications a on a.owner_id='fr-intake:' || r.id::text and a.request_key='fr_vfs'
      where r.profiles_test_only=${testOnly} and (a.status in ('attempting','needs_action','confirmed','delivering')
        or (a.status='uncertain' and a.document is null))`;
    for (const row of pending) {
      const service = createBookingService({store, deliver:recipient(row), loadApplicants:() => applicants(row.id), now});
      const owner = "fr-intake:" + row.id;
      try {
        if (row.status === "needs_action" || row.status === "uncertain") {
          const record = await store.get(owner, row.booking_id);
          if (record.revision !== row.revision || record.hasDocument || !record.slot) continue;
          const {city,date,time} = record.slot;
          const {visaCategory:category,visaSubcategory:subcategory,slotCategory} = record.criteria;
          const expected = {route:"fr_vfs", city,date,time,category,subcategory,appointmentType:appointmentType(subcategory)};
          const receipt = await operator.readConfirmation({requestId:row.id,slot:{...expected}});
          const verified = reviewedResult(receipt, "confirmed", row.id, expected, slotCategory);
          const current = verified ? await service.receiveConfirmation(owner, record.id, record.revision, verified) : record;
          await alertApplicant(row, current);
        } else if (row.status === "confirmed") {
          await service.send(owner, row.booking_id, row.revision);
        } else {
          await service.tick(owner);
        }
      } catch (error) {
        if (error.status !== 409) throw error;
      }
    }
  }

  async function calendarCandidates() {
    const current = now();
    return sql`select c.request_id::text as "requestId", c.signal_id::text as "signalId",
        c.city, c.category, c.subcategory, c.people, c.places, c.visit_date::text as date,
        to_char(c.visit_time,'HH24:MI') as time, to_char(c.time_from,'HH24:MI') as "timeFrom",
        to_char(c.time_to,'HH24:MI') as "timeTo",
        to_char(c.checked_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "checkedAt"
      from booking_intake.france_calendar_candidates c left join booking_private.applications a
        on a.owner_id='fr-intake:' || c.request_id::text and a.request_key='fr_vfs'
      where c.test_only=${testOnly} and (a.id is null or a.status='searching')
        and c.checked_at between ${new Date(+current-feedLifetime).toISOString()} and ${current.toISOString()}
      order by c.profiles_ready_at, c.request_id, c.visit_date, (c.visit_time is null or c.places is null), c.visit_time, c.signal_id`;
  }

  async function onSlot(signal, offer) {
    const {requestId} = signal;
    if (typeof offer?.subcategory !== "string") return;
    const expectedType = appointmentType(offer.subcategory);
    if (offer.route !== "fr_vfs" || offer.appointmentType !== expectedType ||
        (offer.requestId !== undefined && String(offer.requestId) !== requestId) ||
        !Object.hasOwn(cities, offer.city) || !validDate(offer.date) ||
        !validTime(offer.time) ||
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
    const snapshot = {city:offer.city, category:slotCategory, checkedAt:offer.checkedAt, slots:[slot], complete:false, calendarSignal:signal};
    // The customer's request has its own store namespace, isolated from the owner's cabinet.
    const owner = "fr-intake:" + row.id;
    const criteria = {
      intakeRequestId:row.id, cities:row.cities, visaCategory:offer.category, visaSubcategory:offer.subcategory,
      slotCategory, people:row.people, dateFrom:row.date_from, dateTo:row.date_to,
      timeFrom:row.time_from, timeTo:row.time_to, weekdays:[1,2,3,4,5,6,7], excludedDates:[], mode:"review",
    };
    const record = await store.create(owner, criteria, "fr_vfs");
    if (record.status !== "searching") return record.status;
    const service = createBookingService({
      store:{...store, readFeed:async () => [snapshot]}, now,
      loadApplicants:() => applicants(row.id),
      provider:{prepare:async ({record:current, attemptKey}) => {
        const result = await operator.prepare({requestId:row.id, slot:{...offer}, applicants:current.criteria.applicants, attemptKey});
        if (result?.status === "unavailable") return result;
        return reviewedResult(result, "awaiting_user", row.id, offer, slotCategory);
      }},
      deliver:recipient(row),
    });
    const [updated] = await service.tick(owner);
    await alertApplicant(row, updated);
    return updated.status;
  }

  async function processSignals() {
    for (const signal of await calendarCandidates()) {
      const {requestId,city,category,subcategory,date,time,places,checkedAt} = signal;
      if (!freshCheck(checkedAt, now()) || !searchPeriodOpen({cities:[city],dateTo:date,timeTo:time || signal.timeTo}, now())) continue;
      const route = "fr_vfs", type = appointmentType(subcategory);
      if (time && places) {
        await onSlot(signal, {route,city,category,subcategory,date,time,places,checkedAt,appointmentType:type});
        continue;
      }
      // A day or a time without capacity can only trigger a personal calendar check.
      if (typeof operator.availableSlots !== "function") continue;
      const claim = await sql`insert into booking_intake.france_calendar_lookups as old (request_id,signal_id,checked_at)
        select c.request_id,c.signal_id,c.checked_at from booking_intake.france_calendar_candidates c
        where c.request_id=${requestId} and c.signal_id=${signal.signalId} and c.checked_at=${checkedAt}
          and not exists (select 1 from booking_private.applications a where a.owner_id='fr-intake:' || c.request_id::text
            and a.request_key='fr_vfs' and a.status <> 'searching')
        on conflict (request_id,signal_id) do update set checked_at=excluded.checked_at
          where old.checked_at < excluded.checked_at returning request_id`;
      if (!claim.length) continue;
      const search = {requestId,route,cities:[city],category,subcategory,people:signal.people,dateFrom:date,dateTo:date,
        timeFrom:time || signal.timeFrom,timeTo:time || signal.timeTo};
      for await (const slot of await operator.availableSlots(search, () => applicants(requestId))) {
        if (slot?.city !== city || slot.date !== date || (time && slot.time !== time) ||
            slot.category !== category || slot.subcategory !== subcategory || slot.appointmentType !== type) continue;
        const status = await onSlot(signal, slot);
        if (status && status !== "searching") break;
      }
    }
  }
  return {processSignals, recover};
}
