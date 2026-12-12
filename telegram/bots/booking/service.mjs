import { PDFDocument } from "pdf-lib";
import { validDate, validTime } from "./slot-time.mjs";
export { validDate, validTime } from "./slot-time.mjs";
import { cities as franceCentres } from "../../../supabase/functions/booking-telegram/cities.mjs";

export { vfsDashboard as VFS_LOGIN } from "../../../supabase/functions/booking-telegram/launch.mjs";

const cabinetCities = new Set(["moscow", "spb", "ekb"]);
const zones = new Map(Object.entries(franceCentres).map(([city, centre]) => [city, centre.zone]));
const clocks = new Map([...new Set(zones.values())].map(timeZone => [timeZone, new Intl.DateTimeFormat("sv-SE", {
  timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
})]));
const category = "tourism-standard";
class BookingError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function requireValue(condition, message) {
  if (!condition) throw new BookingError(400, message);
}
const localTime = (date, city) => clocks.get(zones.get(city)).format(date);
// Окно начинается в нулевую секунду указанной минуты.
const earliestStart = (date, city) => localTime(new Date(Math.ceil(date.getTime() / 60_000) * 60_000), city);
export function searchPeriodOpen(criteria, current) {
  const end = criteria.dateTo + " " + criteria.timeTo;
  return criteria.cities.some(city => earliestStart(current, city) <= end);
}
const textField = value => typeof value === "string" && value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
const passportKey = value => typeof value === "string" ? value.toUpperCase().replace(/[\s-]/g, "") : "";

function parseCriteria(form, current) {
  requireValue(form && typeof form === "object", "Нужны условия поиска.");
  const { cities, dateFrom, dateTo, timeFrom, timeTo, weekdays, excludedDates, mode, email, applicants } = form;
  requireValue(Array.isArray(cities) && cities.length && cities.every(city => cabinetCities.has(city)), "Выберите город из списка.");
  requireValue(validDate(dateFrom) && validDate(dateTo) && dateFrom <= dateTo, "Укажите правильный интервал дат.");
  requireValue(validTime(timeFrom) && validTime(timeTo) && timeFrom <= timeTo, "Укажите правильный интервал местного времени.");
  requireValue(Array.isArray(weekdays) && weekdays.length && weekdays.every(d => Number.isInteger(d) && d >= 1 && d <= 7),
    "Выберите дни недели.");
  requireValue(Array.isArray(excludedDates) && excludedDates.every(validDate), "Проверьте исключённые даты.");
  requireValue(["auto", "review"].includes(mode), "Выберите режим записи.");
  requireValue(textField(email) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()), "Проверьте адрес электронной почты.");
  requireValue(Array.isArray(applicants) && applicants.length, "Добавьте заявителей.");
  const today = cities.map(city => localTime(current, city).slice(0, 10)).sort().at(-1);
  const passports = new Set();
  const people = applicants.map(person => {
    requireValue(textField(person?.firstName) && textField(person?.lastName), "Укажите имя и фамилию каждого заявителя.");
    const passport = passportKey(person.passport);
    requireValue(textField(person.passport) && passport && !passports.has(passport), "Проверьте номера паспортов. Каждый участник указывается один раз.");
    requireValue(validDate(person.birthDate) && person.birthDate <= today, "Проверьте даты рождения заявителей.");
    passports.add(passport);
    return { firstName: person.firstName.trim(), lastName: person.lastName.trim(), passport: person.passport.trim(), birthDate: person.birthDate };
  });
  return { cities: [...new Set(cities)], dateFrom, dateTo, timeFrom, timeTo, weekdays: [...new Set(weekdays)],
    excludedDates: [...new Set(excludedDates)], mode, email: email.trim(), applicants: people };
}

export const feedLifetime = 5 * 60_000;
const recoveryDelay = 15 * 60_000;
const slotTakenNote = "Центр сообщил, что место уже занято. Поиск продолжается.";

export function freshCheck(checkedAt, current) {
  const age = current - Date.parse(checkedAt);
  return age >= 0 && age <= feedLifetime;
}

async function externalCall(operation, timeoutMs = 60_000) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Время ожидания ответа истекло."));
    }, timeoutMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => operation(controller.signal)), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function publicMethod(method) {
  return async (...args) => {
    try {
      return await method(...args);
    } catch (error) {
      if (error instanceof BookingError) throw error;
      if (error?.status === 404) throw new BookingError(404, "Заявка не найдена.");
      if (error?.status === 409) throw new BookingError(409, "Заявка уже изменилась. Обновите карточку.");
      if (error?.status === 400) throw new BookingError(400, "Проверьте данные запроса.");
      throw new BookingError(503, "Не удалось получить данные заявки. Обновите карточку.");
    }
  };
}

function matchesCriteria(criteria, slot) {
  if (!slot || !criteria.cities.includes(slot.city) || slot.category !== (criteria.slotCategory ?? category) ||
      !validDate(slot.date) || !validTime(slot.time) || !Number.isSafeInteger(slot.places) ||
      slot.places < (criteria.people ?? criteria.applicants.length) || slot.date < criteria.dateFrom || slot.date > criteria.dateTo ||
      slot.time < criteria.timeFrom || slot.time > criteria.timeTo || criteria.excludedDates.includes(slot.date)) return false;
  const weekday = new Date(slot.date + "T00:00:00Z").getUTCDay() || 7;
  return criteria.weekdays.includes(weekday);
}

function availableForBooking(criteria, slot, current) {
  return matchesCriteria(criteria, slot) && slot.date + " " + slot.time >= earliestStart(current, slot.city);
}

function freshSnapshots(feed, criteria, current) {
  return feed.filter(s => {
    return s?.category === (criteria.slotCategory ?? category) && criteria.cities.includes(s.city) && Array.isArray(s.slots) &&
      freshCheck(s.checkedAt, current);
  });
}

function cleanSlot({ city, date, time, places, category }) {
  return { city, date, time, places, category };
}

const polling = record => record.status === "searching" ||
  (record.status === "needs_action" && !record.criteria.intakeRequestId);

function sameSlot(left, right) {
  return left && right && ["city", "date", "time", "places", "category"].every(field => left[field] === right[field]);
}

function sameApplicants(applicants, passports) {
  if (!Array.isArray(passports) || passports.length !== applicants.length) return false;
  const expected = applicants.map(person => passportKey(person.passport)).sort();
  const actual = passports.map(passportKey).sort();
  return expected.length > 0 && expected.every((passport, index) => passport && passport === actual[index]);
}

async function checkDocument(record, input) {
  const { slot, reference, bytes } = input ?? {};
  requireValue(matchesCriteria(record.criteria, slot), "Запись в документе должна соответствовать всем условиям заявки.");
  if (record.slot) {
    requireValue(["city", "date", "time"].every(k => record.slot[k] === slot[k]), "Центр, дата и время должны совпадать с выбранным окном.");
  }
  requireValue(textField(reference) && reference.trim().length <= 256, "Укажите номер подтверждения центра.");
  requireValue(bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= 10 * 1024 * 1024,
    "Приложите исходный PDF центра размером до 10 МБ.");
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  requireValue(/^%PDF-\d\.\d/.test(file.subarray(0, 12).toString("latin1")) &&
    /%%EOF\s*$/.test(file.subarray(-1024).toString("latin1")), "Файл должен быть полным документом PDF.");
  let readable = false;
  try {
    const document = await PDFDocument.load(file, { updateMetadata: false, throwOnInvalidObject: true });
    const pages = document.getPages();
    readable = pages.length > 0 && pages.every(page => {
      const { width, height } = page.getSize();
      return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0;
    });
  } catch { /* В карточку не попадают внутренние сведения файла и парсера. */ }
  requireValue(readable, "Не удалось прочитать страницы PDF. Приложите полный оригинал подтверждения без пароля.");
  return { slot: cleanSlot(slot), reference: reference.trim(), bytes: file };
}
function requireState(record, revision, states) {
  if (revision !== record.revision || !states.includes(record.status)) {
    throw new BookingError(409, "Заявка уже изменилась. Обновите карточку.");
  }
}

async function officialDocument(record, result, applicants) {
  if (result?.status !== "confirmed" || !sameApplicants(applicants, result.passports)) return null;
  try {
    return await checkDocument(record, result);
  } catch (error) {
    if (error instanceof BookingError) return null;
    throw error;
  }
}

export function createBookingService({ store, provider, deliver, loadApplicants, now = () => new Date() }) {
  const currentTime = () => new Date(now());
  async function send(owner, id, revision) {
    const record = await store.get(owner, id);
    requireState(record, revision, ["confirmed", "uncertain"]);
    if (!record.hasDocument) throw new BookingError(409, "Сначала сохраните документ подтверждения.");
    const bytes = await store.readDocument(owner, id);
    if (!bytes) throw new BookingError(503, "Не удалось прочитать документ подтверждения.");
    const locked = await store.transition(owner, id, revision, record.status, "delivering", { note: "Отправляем документ в личный чат." });
    try {
      await externalCall(() => deliver(owner, bytes, locked));
    } catch (error) {
      if (error?.definitelyNotSent === true) {
        return store.transition(owner, id, locked.revision, "delivering", "confirmed", {
          note: "Telegram отклонил отправку. Откройте карточку и отправьте сохранённый документ повторно."
        });
      }
      return store.transition(owner, id, locked.revision, "delivering", "uncertain", {
        note: "Результат отправки неизвестен. Проверьте личный чат перед повторной отправкой документа."
      });
    }
    return store.transition(owner, id, locked.revision, "delivering", "delivered", { note: "Документ отправлен в личный чат." });
  }

  async function saveAndDeliver(owner, record, document) {
    const saved = await store.saveDocument(owner, record.id, record.revision, document);
    try {
      return await send(owner, saved.id, saved.revision);
    } catch (error) {
      if (error.status !== 409) throw error;
      return store.get(owner, saved.id);
    }
  }

  async function confirm(owner, id, revision, input) {
    const record = await store.get(owner, id);
    requireState(record, revision, ["searching", "needs_action", "uncertain", "expired"]);
    if (record.hasDocument) throw new BookingError(409, "Документ подтверждения уже сохранён.");
    requireValue(input?.attested === true, "Сверьте реквизиты записи и паспорт каждого участника с оригиналом подтверждения.");
    const document = await checkDocument(record, input);
    let locked = record;
    if (record.status === "searching") locked = await store.claim(owner, id, revision, document.slot);
    if (record.status === "expired") {
      locked = await store.transition(owner, id, revision, "expired", "attempting", { slot: document.slot, note: "" });
    }
    return saveAndDeliver(owner, locked, document);
  }

  async function reconcileAbsent(owner, id, revision, input) {
    const record = await store.get(owner, id);
    requireState(record, revision, ["uncertain"]);
    if (record.hasDocument) throw new BookingError(409, "Запись уже подтверждена. Проверьте доставку документа.");
    requireValue(input?.attested === true, "Подтвердите, что лично проверили отсутствие записи в официальном кабинете.");
    return store.transition(owner, id, revision, "uncertain", "stopped", {
      note: "Отсутствие записи проверено в официальном кабинете. Поиск остановлен."
    });
  }

  async function processSlot(owner, record, slot, checkedAt, calendarSignal) {
    const locked = await store.claim(owner, record.id, record.revision, slot, checkedAt, record, calendarSignal);
    const next = (status, note) => store.transition(owner, locked.id, locked.revision, "attempting", status, { checkedAt, note });
    const unknown = () => next("uncertain", "Исход записи не подтверждён. Проверьте официальный кабинет перед любыми действиями.");
    const slotStillFits = () => {
      const current = currentTime();
      return freshCheck(checkedAt, current) && availableForBooking(record.criteria, slot, current);
    };
    const waitForFreshSlot = () => store.transition(owner, record.id, locked.revision, "attempting", "searching", {
      slot: null, checkedAt, note: "Данные окна устарели. Ожидаем следующую проверку."
    });
    if (!slotStillFits()) return waitForFreshSlot();
    let applicants;
    try {
      applicants = loadApplicants ? await loadApplicants(record) : record.criteria.applicants;
      requireValue(Array.isArray(applicants) && applicants.length === (record.criteria.people ?? record.criteria.applicants.length),
        "Проверьте заполненные анкеты всех участников.");
    } catch {
      return next("searching", "Не удалось прочитать анкеты всей группы для подготовки записи.");
    }
    if (!slotStillFits()) return waitForFreshSlot();
    let result;
    try {
      const forProvider = loadApplicants ? { ...locked, criteria: { ...locked.criteria, applicants } } : locked;
      const attempt = { record:forProvider, slot, attemptKey:locked.id + ":" + locked.revision };
      // Customer applications always end at the visible review screen, including older auto-mode rows.
      result = locked.criteria.intakeRequestId
        ? await externalCall(signal => provider.prepare({ ...attempt, signal }), provider.prepareTimeoutMs)
        : await externalCall(() => provider.book(attempt));
    } catch {
      return unknown();
    }
    if (result?.status === "unavailable" && result.bookingCreated === false) {
      return next("searching", slotTakenNote);
    }
    if (locked.criteria.intakeRequestId) {
      if (result?.status !== "awaiting_user" || !result.slot ||
          !["city","date","time","category"].every(field => result.slot[field] === locked.slot[field]) ||
          !sameApplicants(applicants, result.passports)) return unknown();
      return next("needs_action", "Проверьте итоговую страницу VFS и лично нажмите последнюю кнопку в своём кабинете.");
    }
    if (result?.status === "needs_action") {
      return next("uncertain", "Оператор запросил личное действие. Проверьте запись в официальном кабинете, затем приложите подтверждение или укажите, что записи нет.");
    }
    const document = await officialDocument(locked, result, applicants);
    return document ? saveAndDeliver(owner, locked, document) : unknown();
  }

  async function receiveConfirmation(owner, id, revision, result) {
    const record = await store.get(owner, id);
    requireState(record, revision, ["needs_action", "uncertain"]);
    if (!record.criteria.intakeRequestId || !record.slot || record.hasDocument || result?.status !== "confirmed") return record;
    const document = await officialDocument(record, result, await loadApplicants(record));
    return document ? saveAndDeliver(owner, record, document) : record;
  }

  async function search(owner, record, feed) {
    const current = currentTime();
    const { criteria, id, revision } = record;
    const updateSearch = (to, patch) => store.transition(owner, id, revision, record.status, to, patch, record);
    if (!searchPeriodOpen(criteria, current)) {
      return updateSearch("expired", { slot: null, note: "Период поиска завершён." });
    }

    const snapshots = freshSnapshots(feed ?? [], criteria, current);
    const candidates = snapshots.flatMap(s => s.slots
      .filter(slot => slot?.city === s.city && availableForBooking(criteria, slot, current))
      .map(slot => ({ slot: cleanSlot(slot), checkedAt: s.checkedAt, calendarSignal: s.calendarSignal })));
    candidates.sort((a, b) => a.slot.date.localeCompare(b.slot.date) || a.slot.time.localeCompare(b.slot.time) ||
      criteria.cities.indexOf(a.slot.city) - criteria.cities.indexOf(b.slot.city));
    for (const { slot, checkedAt, calendarSignal } of candidates) {
      if (record.note === slotTakenNote && sameSlot(record.slot, slot) &&
          Date.parse(checkedAt) <= Date.parse(record.checkedAt)) continue;
      const canPrepare = criteria.intakeRequestId && typeof provider?.prepare === "function";
      const canBook = !criteria.intakeRequestId && criteria.mode === "auto" && typeof provider?.book === "function";
      if (record.status === "searching" && (canPrepare || canBook)) {
        try {
          return await processSlot(owner, record, slot, checkedAt, calendarSignal);
        } catch (error) {
          if (error?.code === "SLOT_CAPACITY") continue;
          throw error;
        }
      }
      if (criteria.intakeRequestId) return record;
      const note = "Найдено подходящее окно. Откройте официальный кабинет, проверьте доступность и подтвердите запись.";
      const changed = !sameSlot(record.slot, slot);
      if (record.status === "needs_action" && !changed && record.checkedAt === checkedAt && record.note === note) return record;
      return updateSearch("needs_action", {
        ...(changed ? { slot } : {}), checkedAt, note
      });
    }

    if (record.note === slotTakenNote && candidates.length) return record;

    const complete = new Set(snapshots.filter(s => s.complete !== false).map(s => s.city));
    let note = "По проверенным городам подходящих мест пока нет.";
    if (candidates.length) note = "Доступные для группы места из этой проверки уже распределены. Ожидаем свежие данные.";
    else if (feed === null) note = "Источник сейчас недоступен. Нет свежих проверенных данных по выбранным городам.";
    else if (!snapshots.length) note = "Нет свежих проверенных данных по выбранным городам.";
    else if (!criteria.cities.every(city => complete.has(city))) note = "Проверены не все условия или города. Полных свежих данных пока нет.";
    const millis = Math.max(Date.parse(record.checkedAt) || 0, ...snapshots.map(s => Date.parse(s.checkedAt)));
    const checkedAt = millis ? new Date(millis).toISOString() : record.checkedAt;
    if (record.status !== "searching" || note !== record.note || checkedAt !== record.checkedAt) {
      return updateSearch("searching", {
        ...(record.slot ? { slot: null } : {}), note, checkedAt
      });
    }
    return record;
  }

  async function tick(owner) {
    const records = await store.list(owner);
    let feed = null;
    if (records.some(polling)) {
      try {
        const result = await store.readFeed();
        if (Array.isArray(result)) feed = result;
      } catch { /* null сохраняет различие между сбоем и успешным пустым ответом. */ }
    }
    let firstError;
    for (const record of records) {
      try {
        if (polling(record)) {
          await search(owner, record, feed);
        } else if (record.status === "confirmed" && !record.note) {
          await send(owner, record.id, record.revision);
        } else if (["attempting", "delivering"].includes(record.status) &&
            currentTime() - Date.parse(record.updatedAt) >= recoveryDelay) {
          const note = record.status === "delivering"
            ? "Результат отправки неизвестен. Проверьте личный чат перед повторной отправкой документа."
            : "Исход записи не подтверждён. Проверьте официальный кабинет перед любыми действиями.";
          await store.transition(owner, record.id, record.revision, record.status, "uncertain", { note });
        }
      } catch (error) {
        if (error?.status !== 409) firstError ??= error;
      }
    }
    if (firstError) throw firstError;
    return store.list(owner);
  }

  const methods = {
    create: (owner, criteria, requestKey) => store.create(owner, parseCriteria(criteria, currentTime()), requestKey),
    edit: (owner, id, revision, criteria) => store.edit(owner, id, revision, parseCriteria(criteria, currentTime())),
    get: (owner, id) => store.get(owner, id),
    list: owner => store.list(owner),
    stop: (owner, id, revision) => store.stop(owner, id, revision),
    tick, confirm, receiveConfirmation, send, reconcileAbsent
  };
  return Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, publicMethod(method)]));
}

