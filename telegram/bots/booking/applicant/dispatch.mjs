import { cities } from "../../../../supabase/functions/booking-telegram/cities.mjs";
import { createBookingService, feedLifetime, freshCheck, searchPeriodOpen, validDate, validTime } from "../service.mjs";
import { createStore } from "../store.mjs";
import { applicantStorage } from "./api.mjs";
import { appointmentType } from "./calendar.mjs";
import { logFailure } from "./worker_runtime.mjs";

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
    const whoReviews = operator.singleAccount ? sql`, review_by_operator=true` : sql``;
    const claimed = await sql`update booking_intake.requests r set review_notice_claimed_at=clock_timestamp() ${whoReviews}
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
          let receipt;
          try {
            receipt = await operator.readConfirmation({requestId:row.id,slot:{...expected}});
          } catch (error) {
            // The owner can still review an already prepared form while receipt lookup is offline.
            logFailure("Не удалось проверить официальный документ VFS.", error);
          }
          const verified = reviewedResult(receipt, "confirmed", row.id, expected, slotCategory);
          const current = verified ? await service.receiveConfirmation(owner, record.id, record.revision, verified) : record;
          await alertApplicant(row, current);
        } else if (row.status === "confirmed") {
          await service.send(owner, row.booking_id, row.revision);
        } else {
          await service.tick(owner);
        }
      } catch (error) {
        if (error?.status !== 409) logFailure("Не удалось проверить одну из ожидающих заявок.", error);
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

  async function onSlot(signal, offer, prepare = data => operator.prepare(data)) {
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
    const snapshot = {city:offer.city, category:slotCategory, checkedAt:offer.checkedAt, slots:[slot], complete:false,
      calendarSignal:signal.signalId ? signal : undefined};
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
      provider:{prepareTimeoutMs:operator.prepareTimeoutMs, prepare:async ({record:current, attemptKey, signal}) => {
        const result = await prepare({requestId:row.id, slot:{...offer}, applicants:current.criteria.applicants, attemptKey, signal});
        if (result?.status === "unavailable") return result;
        return reviewedResult(result, "awaiting_user", row.id, offer, slotCategory);
      }},
      deliver:recipient(row),
    });
    const [updated] = await service.tick(owner);
    await alertApplicant(row, updated);
    return updated.status;
  }

  async function processSignal(signal) {
    const {requestId,city,category,subcategory,date,time,places,checkedAt} = signal;
    if (!freshCheck(checkedAt, now()) || !searchPeriodOpen({cities:[city],dateTo:date,timeTo:time || signal.timeTo}, now())) return;
    const route = "fr_vfs", type = appointmentType(subcategory);
    if (time && places) {
      await onSlot(signal, {route,city,category,subcategory,date,time,places,checkedAt,appointmentType:type});
      return;
    }
    if (!operator.inspectVisit && typeof operator.availableSlots !== "function") return;
    const claim = await sql`insert into booking_intake.france_calendar_lookups as old (request_id,signal_id,checked_at)
      select c.request_id,c.signal_id,c.checked_at from booking_intake.france_calendar_candidates c
      where c.request_id=${requestId} and c.signal_id=${signal.signalId} and c.checked_at=${checkedAt}
        and not exists (select 1 from booking_private.applications a where a.owner_id='fr-intake:' || c.request_id::text
          and a.request_key='fr_vfs' and a.status <> 'searching')
      on conflict (request_id,signal_id) do update set checked_at=excluded.checked_at
        where old.checked_at < excluded.checked_at returning request_id`;
    if (!claim.length) return;
    const search = {route,cities:[city],category,subcategory,people:signal.people,dateFrom:date,dateTo:date,
      timeFrom:time || signal.timeFrom,timeTo:time || signal.timeTo};
    try {
      if (operator.inspectVisit) {
        return await inspectRequest(requestId, city, signal);
      }
      for await (const slot of await operator.availableSlots(search)) {
        if (slot?.city !== city || slot.date !== date || (time && slot.time !== time) ||
            slot.category !== category || slot.subcategory !== subcategory || slot.appointmentType !== type) continue;
        const status = await onSlot(signal, slot);
        if (status && status !== "searching") break;
      }
    } catch (error) {
      // A failed lookup can be retried while the same observation is still fresh.
      // Never remove a claim for a newer observation.
      await sql`delete from booking_intake.france_calendar_lookups
        where request_id=${requestId} and signal_id=${signal.signalId} and checked_at=${checkedAt}`;
      throw error;
    }
  }

  async function processSignals() {
    if (operator.isBusy?.()) return;
    for (const signal of await calendarCandidates()) {
      if (operator.isBusy?.()) break;
      try {
        await processSignal(signal);
      } catch (error) {
        if (error?.status !== 409) logFailure("Не удалось обработать одно из совпадений календаря.", error);
      }
    }
  }
  async function inspectRequest(requestId, city, observation, owner = null) {
    if (!Object.hasOwn(cities, city) || !/^[1-9]\d*$/.test(String(requestId))) throw new Error("Неверная заявка или город.");
    if (operator.isBusy?.()) return "busy";
    const [request] = await sql`select r.id::text as "requestId", r.category, r.subcategory, r.people,
        r.date_from::text as "dateFrom", r.date_to::text as "dateTo",
        to_char(r.time_from,'HH24:MI') as "timeFrom", to_char(r.time_to,'HH24:MI') as "timeTo"
      from booking_intake.profile_handoff r
      where r.id=${requestId} and r.profiles_test_only=${testOnly} and ${city}=any(r.cities)
        and (${owner}::bigint is null or r.owner_id=${owner})
        and not exists (select 1 from booking_private.applications a where a.owner_id='fr-intake:' || r.id::text
          and a.request_key='fr_vfs' and a.status <> 'searching')`;
    if (!request || !searchPeriodOpen({cities:[city],dateTo:request.dateTo,timeTo:request.timeTo}, now())) return "ineligible";
    const search = {...request,city,route:"fr_vfs",appointmentType:appointmentType(request.subcategory)};
    if (observation) {
      if (observation.date < search.dateFrom || observation.date > search.dateTo) return "ineligible";
      search.dateFrom = search.dateTo = observation.date;
      if (observation.time) search.timeFrom = search.timeTo = observation.time;
      await sql`insert into booking_intake.france_visit_checks(request_id,city,started_at)
        values (${request.requestId},${city},${now().toISOString()})
        on conflict (request_id,city) do update set started_at=greatest(booking_intake.france_visit_checks.started_at,excluded.started_at)`;
    }
    return operator.inspectVisit({
      search, loadGroup:() => applicants(request.requestId),
      offerTime:({date,time}, prepare) => {
        if (!validDate(date) || !validTime(time) || date < search.dateFrom || date > search.dateTo ||
            time < search.timeFrom || time > search.timeTo) return;
        // VFS offered this time in the session of this exact saved group. Never broadcast its capacity.
        const offer = {route:search.route,city,category:search.category,subcategory:search.subcategory,
          appointmentType:search.appointmentType,date,time,places:search.people,checkedAt:now().toISOString()};
        return onSlot(observation ?? {requestId:request.requestId}, offer, prepare);
      },
    });
  }
  async function checkNextRequest() {
    if (typeof operator.inspectVisit !== "function" || operator.isBusy?.()) return;
    const current = now();
    const selected = await sql.begin(async tx => {
      await tx`select pg_advisory_xact_lock(821706,3)`;
      const [recent] = await tx`select 1 from booking_intake.france_visit_checks c
        join booking_intake.requests r on r.id=c.request_id where r.profiles_test_only=${testOnly}
          and c.started_at > ${new Date(+current - 30*60_000).toISOString()} limit 1`;
      if (recent) return;
      const rows = await tx`select r.id::text as id, centre.city, r.date_to::text as "dateTo",
          to_char(r.time_to,'HH24:MI') as "timeTo"
        from booking_intake.profile_handoff r cross join lateral unnest(r.cities) with ordinality centre(city,position)
        left join booking_intake.france_visit_checks c on c.request_id=r.id and c.city=centre.city
        where r.profiles_test_only=${testOnly} and not exists (select 1 from booking_private.applications a
          where a.owner_id='fr-intake:' || r.id::text and a.request_key='fr_vfs' and a.status <> 'searching')
        order by c.started_at nulls first, r.profiles_ready_at, r.id, centre.position`;
      const row = rows.find(r => Object.hasOwn(cities,r.city) && searchPeriodOpen({...r,cities:[r.city]},current));
      if (!row) return;
      await tx`insert into booking_intake.france_visit_checks(request_id,city,started_at)
        values (${row.id},${row.city},${current.toISOString()})
        on conflict (request_id,city) do update set started_at=excluded.started_at`;
      return row;
    });
    if (selected) return inspectRequest(selected.id, selected.city);
  }
  return {processSignals, recover, inspectRequest, checkNextRequest};
}
