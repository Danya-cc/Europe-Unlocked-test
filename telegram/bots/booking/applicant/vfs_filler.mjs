import { access, chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { validDate, validTime } from "../slot-time.mjs";
import { telegramReviewPhoto } from "../telegram.mjs";
import { authFile, dashboardBookingControl, loginRequiredFile, loginToDashboard, readVaultConnection, stateDir, vfsRoot } from "./vfs_auth.mjs";
import { logFailure, openBrowser, pilotEvent } from "./worker_runtime.mjs";

const cityNames = {
  moscow: "Москве", spb: "Санкт Петербурге", ekb: "Екатеринбурге", vladivostok: "Владивостоке",
  irkutsk: "Иркутске", kazan: "Казани", kaliningrad: "Калининграде", krasnodar: "Краснодаре",
  krasnoyarsk: "Красноярске", nizhny_novgorod: "Нижнем Новгороде", novosibirsk: "Новосибирске",
  omsk: "Омске", perm: "Перми", rostov_on_don: "Ростове на Дону", samara: "Самаре",
  saratov: "Саратове", ufa: "Уфе", khabarovsk: "Хабаровске",
};
const months = "январь февраль март апрель май июнь июль август сентябрь октябрь ноябрь декабрь".split(" ");
const escapeText = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const label = name => new RegExp("^" + escapeText(name) + "\\s*\\*?$", "i");
const cityLabel = key => new RegExp((key === "rostov_on_don" ? "^Фран?цузский" : "^Французский")
  + " Сервисный Визовый Центр (?:в|во) " + cityNames[key].replaceAll(" ", "[\\s-]+") + "$", "i");
const displayDate = iso => iso.split("-").reverse().join("/");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const reviewHeading = page => page.getByRole("heading", { name: "Детали и оплата", exact: true });
const accessNotice = page => page.getByText(/аккаунт заблокирован|превышает установленный лимит|подтвердите капчу|access denied|account locked|verify you are human/i).first();
function beforeReview(page, marker) {
  // Resolve the active step again at click time, including after an automatic page change.
  return page.locator("body").filter({ has: marker, hasNot: reviewHeading(page) });
}

export async function chooseDropdown(page, control, optionName) {
  await control.click();
  // The popup may be attached to the document body, outside the form.
  const id = await control.getAttribute("aria-controls");
  const list = id && /^[\w:-]+$/.test(id) ? page.locator('[role="listbox"][id="' + id + '"]') : page.getByRole("listbox");
  await list.waitFor({ state: "visible" });
  await list.getByRole("option", { name: optionName, exact: true }).click();
  await list.waitFor({ state: "hidden" });
}

async function fillDate(page, field, iso) {
  const formatted = displayDate(iso);
  if (await field.isEditable()) {
    await field.fill((await field.getAttribute("type")) === "date" ? iso : formatted);
    await field.press("Tab");
  } else {
    await field.click();
    // A readonly calendar can expose month/year controls and an accessible full date.
    const picker = page.locator("ngb-datepicker, [role=dialog]").filter({ visible: true }).last();
    const year = picker.getByRole("combobox", { name: /select year|выберите год/i });
    const month = picker.getByRole("combobox", { name: /select month|выберите месяц/i });
    if (await year.count() === 1 && await month.count() === 1 &&
        await year.evaluate(el => el.tagName === "SELECT") && await month.evaluate(el => el.tagName === "SELECT")) {
      await year.selectOption(iso.slice(0, 4));
      await month.selectOption(String(Number(iso.slice(5, 7))));
    }
    const day = String(Number(iso.slice(8)));
    const cell = picker.getByRole("gridcell", { name: new RegExp("^(?:" + escapeText(formatted) + "|" + iso + ")$") })
      .or(picker.locator('[role="gridcell"]:not([aria-disabled="true"])').filter({ hasText: new RegExp("^" + day + "$") }));
    await cell.click();
  }
  if (![formatted, iso].includes((await field.inputValue()).replace(/\s/g, ""))) throw new Error("Date value mismatch");
}

export async function fillApplicant(page, person) {
  const field = name => page.getByLabel(label(name));
  const textField = (name, placeholder) => field(name).or(page.getByPlaceholder(placeholder));
  // Both selects on the live form initially announce "Выбрать". Scope each to its own caption.
  const dropdown = async name => {
    const named = page.getByRole("combobox", { name: label(name) });
    if (await named.count()) return named;
    return page.getByText(label(name)).locator('xpath=ancestor::*[.//*[@role="combobox"]][1]').getByRole("combobox");
  };
  await textField("Имя", /^введите свое имя$/iu).fill(person.firstName);
  await textField("Фамилия", /^пожалуйста, введите фамилию\.?$/iu).fill(person.lastName);
  await chooseDropdown(page, await dropdown("Пол"), person.sex);
  await fillDate(page, field("Дата рождения").or(page.locator("#dateOfBirth")), person.birthDate);
  const nationality = /^(Россия|РФ|Российская Федерация|Russia|RUS|Russian Federation)$/iu.test(person.nationality)
    ? /^(Россия|Российская Федерация|Russian Federation|Russia)$/iu : person.nationality;
  await chooseDropdown(page, await dropdown("Текущее гражданство"), nationality);
  await textField("Номер паспорта", /^введите номер паспорта$/iu).fill(person.passport);
  await fillDate(page, field("Срок действия паспорта").or(page.locator("#passportExpirtyDate")), person.expiresOn);
  // In the photographed layout one caption covers both boxes.
  const codeBox = page.getByPlaceholder("44", { exact: true });
  const numberBox = page.getByPlaceholder("012345648382", { exact: true });
  const countryCode = (await codeBox.count()) ? codeBox : field("Код страны");
  const phoneNumber = (await numberBox.count()) ? numberBox : field("Контактный номер");
  await countryCode.fill(person.phoneCountryCode);
  await phoneNumber.fill(person.phoneNumber);
  const email = textField("Электронная почта", /^введите адрес электронной почты$/iu);
  await email.fill(person.email);
  await page.getByText(/подождите\s+\d+\s+секунд.*прежде чем сохранять/i).first().waitFor({state:"hidden"});
  await button(beforeReview(page, email), "Сохранить").click();
}

async function showMonth(page, date) {
  const [year, month] = date.split("-").map(Number);
  const header = page.getByText(new RegExp("^(" + months.join("|") + ")\\s+\\d{4}(?:\\s*г\\.?)?$", "i"));
  await header.waitFor();
  const monthIndex = text => {
    const [name, number] = text.trim().toLowerCase().split(/\s+/);
    return Number(number) * 12 + months.indexOf(name);
  };
  const target = year * 12 + month - 1;
  let current = monthIndex(await header.innerText());
  while (current !== target) {
    const step = target > current ? 1 : -1;
    const next = step > 0 ? /^(следующий месяц|next month)$/i : /^(предыдущий месяц|previous month)$/i;
    const arrow = button(page, next);
    if (!await arrow.count() || await arrow.isDisabled()) return false;
    await arrow.click();
    const expected = current + step;
    await page.getByText(new RegExp("^" + months[expected % 12] + "\\s+" + Math.floor(expected / 12) + "(?:\\s*г\\.?)?$", "i")).waitFor();
    current = expected;
  }
  return true;
}

const calendarDate = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeZone: "UTC" });
const noTimes = page => page.getByText(/^(нет доступного времени|нет свободных мест|нет доступных слотов)[.!]?$/i);

async function openDay(page, date) {
  const dayNumber = String(Number(date.slice(8)));
  const cell = page.getByRole("gridcell", { name: calendarDate.format(new Date(date + "T00:00:00Z")), exact: true });
  let target;
  if (await cell.count()) {
    if (await cell.count() !== 1 || !await cell.isVisible() || await cell.isDisabled()) return false;
    const number = cell.getByText(dayNumber, { exact: true });
    target = await number.count() === 1 ? number : cell;
    // VFS exposes grey days as gridcells as well. Inspect the clickable number and its frame.
    const marked = await target.evaluate(el => {
      const cell = el.closest('[role="gridcell"], td') || el;
      let interactive = false;
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (node.matches(':disabled, [aria-disabled="true"]') || style.pointerEvents === "none" || style.cursor === "not-allowed") return false;
        const outlined = style.borderTopStyle === "solid" && parseFloat(style.borderTopWidth) > 0 && style.borderTopColor === style.color;
        if (outlined || style.cursor === "pointer" || node.matches('button, [role="button"], a[href]')) interactive = true;
        if (node === cell) break;
      }
      return interactive;
    });
    if (!marked) return false;
  } else {
    const full = button(page, displayDate(date)).or(button(page, date));
    target = await full.count() ? full : button(page, dayNumber);
  }
  if (await target.count() !== 1 || !await target.isVisible() || await target.isDisabled()) return false;
  const filter = page.getByRole("combobox", { name: "Выберите время записи", exact: true });
  const [previousFilter] = await filter.elementHandles();
  try {
    await target.click();
    // On a date change VFS replaces the filter. Wait for the old element even if its ID is reused.
    if (previousFilter) await previousFilter.waitForElementState("hidden");
  } finally {
    await previousFilter?.dispose();
  }
  return true;
}

function timeRadio(scope, time) {
  const clock = time ? escapeText(time) : "(?:[01]\\d|2[0-3]):[0-5]\\d";
  return scope.getByRole("radio", { name: new RegExp("(?:Выбрать|Выбрано)\\s+Время\\s+" + clock + "$", "i") });
}

function timeRows(page) {
  return page.getByRole("row").filter({ has: timeRadio(page).or(button(page, "Выбрать")) });
}

async function selectTime(page, time) {
  const row = page.getByRole("row").filter({ has: page.getByText(time, { exact: true }) });
  const radio = timeRadio(row, time);
  const pick = radio.or(button(row, "Выбрать"));
  await pick.or(noTimes(page)).first().waitFor({state:"attached"});
  if (await pick.count() !== 1 || await pick.isDisabled()) throw Object.assign(new Error("Unavailable time"), { code: "SLOT_CLOSED" });
  if (await radio.count()) {
    const caption = row.getByText("Выбрать", { exact: true });
    if (await caption.count() === 1 && await caption.isVisible()) await caption.click();
    else await radio.click();
    const selected = row.getByRole("radio", {checked:true}).and(radio)
      .or(row.getByRole("radio", {name:new RegExp("Выбрано\\s+Время\\s+" + escapeText(time) + "$", "i")}));
    await selected.or(reviewHeading(page)).first().waitFor({state:"attached"});
  } else {
    await pick.click();
  }
  if (!(await reviewHeading(page).isVisible())) {
    await button(beforeReview(page, page.getByRole("radio", { name: "Выберите слот", exact: true })), "Продолжить").click();
  }
}

async function chooseVisit(page, {date,time}) {
  await page.getByRole("radio", { name: "Выберите слот", exact: true }).check();
  const foundMonth = await showMonth(page, date);
  if (!foundMonth || !await openDay(page, date))
    throw Object.assign(new Error("Unavailable day"), { code: "SLOT_CLOSED" });
  await selectTime(page, time);
}

async function checkReview(page, slot, applicants, path) {
  await reviewHeading(page).waitFor();
  for (const name of [cityLabel(slot.city), slot.category, slot.subcategory]) {
    await page.getByText(name, { exact: true }).waitFor();
  }
  const cards = page.getByText(/^Заявитель\s+\d+$/i);
  await cards.first().waitFor();
  if (await cards.count() !== applicants.length) throw new Error("Different party in review");
  const passports = [];
  for (const [i, person] of applicants.entries()) {
    const card = page.getByText("Заявитель " + (i + 1), { exact: true });
    await card.click();
    const passport = page.getByText(person.passport, { exact: true });
    await passport.waitFor();
    passports.push((await passport.innerText()).trim());
    await card.click();
  }
  // Crop to the appointment details. Expanded applicant cards never enter the Telegram photo.
  const details = page.getByText("Тип записи", { exact: true })
    .locator('xpath=ancestor::*[.//*[normalize-space(.)="Время"]][1]');
  for (const text of [slot.appointmentType === "prime-time" ? /^prime[ -]time$/i : "Стандартная", displayDate(slot.date), slot.time]) {
    await details.getByText(text, { exact: true }).waitFor();
  }
  if (await details.getByText(/^Заявитель\s+\d+$/i).count()) throw new Error("Cannot isolate appointment summary");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const clip = await details.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return { x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height };
  });
  await page.screenshot({ path, fullPage: true, clip, animations: "disabled" });
  await chmod(path, 0o600);
  if (activeBrowser && page.context().browser() === activeBrowser) activeReview = { page, path };
  return passports;
}

// Starts on the centre selection page. All clickable actions before review are explicit.
function routeDropdown(page, text) {
  const exact = new RegExp("^" + escapeText(text) + "$", "i");
  // VFS also labels the subcategory as the centre. Its displayed value identifies the correct field.
  return page.getByRole("combobox").filter({ hasText: exact }).or(page.getByRole("combobox", { name: exact }));
}

async function selectRoute(page, slot) {
  await chooseDropdown(page, routeDropdown(page, "Выберите свой Центр приложений"), cityLabel(slot.city));
  await chooseDropdown(page, routeDropdown(page, "Выберите категорию записи"), slot.category);
  await chooseDropdown(page, routeDropdown(page, "Выберите подкатегорию"), slot.subcategory);
  return routeDropdown(page, slot.subcategory);
}

async function enterGroup(page, subcategory, applicants) {
  await button(beforeReview(page, subcategory), "Продолжить").click();
  for (const [i, person] of applicants.entries()) {
    if (i) await button(page, /добавить ещ[её] одного заявителя/i).click();
    await fillApplicant(page, person);
  }
  await button(beforeReview(page, button(page, /добавить ещ[её] одного заявителя/i)), "Продолжить").click();
}

export async function fillToReview(page, { slot, applicants }, photoPath) {
  await enterGroup(page, await selectRoute(page, slot), applicants);
  await chooseVisit(page, slot);
  return checkReview(page, slot, applicants, photoPath);
}

async function nearestDay(page) {
  const opening = page.getByText(/^Ближайший доступный слот для\s+\d+\s+заявител[ьяей]*\s*:\s*\d{2}\/\d{2}\/\d{4}\s*$/i);
  const none = page.getByText(/^(?:к сожалению[,.]?\s*)?(?:на данный момент\s*)?(?:нет доступных слотов|нет доступных мест для записи|мест для записи нет)[.!]?$/i);
  await opening.or(none).or(accessNotice(page)).first().waitFor();
  if (await accessNotice(page).isVisible())
    throw Object.assign(new Error("Требуется ручной вход владельца."), {code:"OWNER_LOGIN_REQUIRED"});
  if (await none.isVisible()) return null;
  const date = (await opening.innerText()).trim().slice(-10).split("/").reverse().join("-");
  if (!validDate(date)) throw new Error("Unexpected nearest date");
  return date;
}

async function offeredTimes(page, search) {
  const rows = timeRows(page);
  await rows.first().or(noTimes(page)).first().waitFor();
  const times = new Set();
  for (const row of await rows.all()) {
    if (!await row.isVisible()) continue;
    const cell = row.getByText(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
    if (await cell.count() !== 1) continue;
    const time = (await cell.innerText()).trim();
    const pick = timeRadio(row, time).or(button(row, "Выбрать"));
    if (await pick.count() !== 1 || await pick.isDisabled()) continue;
    if (time >= search.timeFrom && time <= search.timeTo) times.add(time);
  }
  return [...times].sort();
}

// Read only the ordinary UI in this group's current booking journey.
export async function inspectVisitPage(page, {search, loadGroup, offerTime}, outputPath = reviewFile) {
  pilotEvent("ROUTE");
  const routeControl = await selectRoute(page, search);
  const nearest = await nearestDay(page);
  if (!nearest || nearest > search.dateTo) return "no_match";
  pilotEvent("LOAD_GROUP");
  const group = await loadGroup();
  if (!group.length || group.length !== search.people) throw new Error("Group changed");
  pilotEvent("APPLICANTS");
  await enterGroup(page, routeControl, group);
  pilotEvent("CALENDAR");
  await page.getByRole("radio", {name:"Выберите слот",exact:true}).check();
  const start = nearest > search.dateFrom ? nearest : search.dateFrom;
  const cursor = new Date(start + "T00:00:00Z");
  let shownMonth;
  while (cursor.toISOString().slice(0,10) <= search.dateTo) {
    const date = cursor.toISOString().slice(0,10);
    cursor.setUTCDate(cursor.getUTCDate()+1);
    if (shownMonth !== date.slice(0,7)) {
      if (!await showMonth(page,date)) break;
      shownMonth = date.slice(0,7);
    }
    if (!await openDay(page,date)) continue;
    const tried = new Set();
    const more = button(page,/^Загрузить ещ[её]$/i);
    for (;;) {
      for (const time of await offeredTimes(page,search)) {
        if (tried.has(time)) continue;
        tried.add(time);
        const status = await offerTime({date,time}, async ({requestId,slot,applicants,signal}) => {
          signal?.throwIfAborted();
          if (applicants.length !== group.length || group.some((p,i) => p.passport !== applicants[i].passport))
            throw new Error("Group changed during inspection");
          const cancel = () => { void page.close().catch(() => {}); };
          signal?.addEventListener("abort",cancel,{once:true});
          try {
            pilotEvent("TIME_SELECTION");
            await selectTime(page,time);
            pilotEvent("REVIEW");
            const passports = await checkReview(page,slot,group,outputPath({...slot,requestId}));
            return {status:"awaiting_user",requestId,slot,passports};
          } finally {
            signal?.removeEventListener("abort",cancel);
          }
        });
        if (status && status !== "searching") return status;
      }
      if (!await more.isVisible() || await more.isDisabled()) break;
      const rows = timeRows(page);
      const previous = await rows.count();
      await more.click();
      await Promise.race([rows.nth(previous).waitFor(), more.waitFor({state:"hidden"}),
        more.and(page.locator(":disabled, [aria-disabled=true]")).waitFor()]);
    }
  }
  return "no_match";
}

function reviewFile({ requestId, city, date, time }) {
  if (!/^[1-9]\d*$/.test(requestId) || !Object.hasOwn(cityNames, city) || !validDate(date) || !validTime(time)) {
    throw new TypeError("Invalid visit");
  }
  return join(stateDir, "reviews", String(requestId), city + "_" + date + "_" + time.replace(":", ""), "ready.png");
}

let occupied = false;
let accessPaused = false;
let activeBrowser;
let activeReview;

export async function currentReviewPhoto(review, path) {
  if (review?.path !== path || review.page.isClosed() || !await reviewHeading(review.page).isVisible() ||
      await accessNotice(review.page).isVisible()) {
    throw Object.assign(new Error("Итоговая страница больше не открыта."), {code:"REVIEW_CLOSED"});
  }
  return readFile(path);
}

export async function checkSessionFiles(session, pause) {
  try {
    await access(pause);
    throw Object.assign(new Error("Требуется ручной вход владельца."), {code:"OWNER_LOGIN_REQUIRED"});
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await access(session);
}

const intake = {
  environment: "live",
  singleAccount: true,
  isBusy: () => occupied || accessPaused,
  close: () => activeBrowser?.close().catch(() => {}),
  waitForOwner: () => activeBrowser?.isConnected()
    ? new Promise(resolve => activeBrowser.once("disconnected",resolve)) : Promise.resolve(),
  async checkSetup() {
    try { await checkSessionFiles(authFile, loginRequiredFile); }
    catch (error) { logFailure("Сначала выполните npm run vfs:auth.", error); throw error; }
  },
  prepareTimeoutMs: 8 * 60_000,
  async prepare({ requestId, slot, applicants, signal }) {
    const path = reviewFile({...slot, requestId});
    return this.useCabinet(signal, async page => {
      const passports = await fillToReview(page, {slot,applicants}, path);
      return {status:"awaiting_user",requestId,slot,passports};
    });
  },
  async inspectVisit(details) {
    return this.useCabinet(undefined, page => inspectVisitPage(page, details));
  },
  async inspectVisitWithLogin(details, signal) {
    pilotEvent("CHECK_ACCESS");
    const paused = await access(loginRequiredFile).then(() => true, error => {
      if (error.code !== "ENOENT") throw error;
      return false;
    });
    if (paused) throw Object.assign(new Error(), {code:"VFS_ACCESS_PAUSED"});
    const login = process.env.TEST_VFS_MANUAL_LOGIN === "1"
      ? {manual:true}
      : await readVaultConnection(process.env.TEST_VFS_OWNER_DATABASE_URL || "");
    return this.useCabinet(signal, page => inspectVisitPage(page, details), login);
  },
  async useCabinet(signal, work, login) {
    if (occupied || accessPaused) throw new Error("Owner window unavailable");
    if (!/^[1-9]\d*$/.test(process.env.BOOKING_OWNER_ID || "") || !process.env.BOOKING_INTAKE_BOT_TOKEN) {
      throw new Error("Owner notification is not configured");
    }
    occupied = true;
    let browser, page;
    const close = () => { void browser?.close().catch(() => {}); };
    try {
      pilotEvent("OPEN_BROWSER");
      browser = await openBrowser();
      activeBrowser = browser;
      browser.once("disconnected", () => { occupied = false; activeBrowser = undefined; activeReview = undefined; });
      signal?.addEventListener("abort", close, { once: true });
      signal?.throwIfAborted();
      const context = await browser.newContext(login ? {} : { storageState: authFile });
      page = await context.newPage();
      page.once("close", close);
      page.setDefaultTimeout(45_000);
      const checkOrigin = frame => {
        if (frame !== page.mainFrame()) return;
        const url = new URL(frame.url());
        if (!url.href.startsWith(vfsRoot) || /\/login\/?$/.test(url.pathname)) {
          accessPaused = true;
          close();
        }
      };
      if (login) await loginToDashboard(page, login);
      page.on("framenavigated", checkOrigin);
      page.on("response", response => {
        if (![401,403,429].includes(response.status()) || !response.request().isNavigationRequest()) return;
        if (response.url().startsWith(vfsRoot)) { accessPaused = true; close(); }
      });
      if (!login) {
        const response = await page.goto(vfsRoot + "dashboard", { waitUntil: "domcontentloaded" });
        if (!response?.ok()) {
          accessPaused = true;
          throw Object.assign(new Error("Dashboard unavailable"), { code: "HTTP_" + (response?.status() ?? "UNKNOWN") });
        }
      }
      await dashboardBookingControl(page).click();
      const result = await work(page);
      if (accessPaused || await accessNotice(page).isVisible()) {
        accessPaused = true;
        throw Object.assign(new Error("Доступ приостановлен"),{code:"OWNER_LOGIN_REQUIRED"});
      }
      page.off("framenavigated", checkOrigin);
      if (result?.status !== "awaiting_user" && result !== "needs_action" && result !== "uncertain") await browser.close();
      return result;
    } catch (error) {
      if (error.code === "VFS_ACCESS_PAUSED") accessPaused = true;
      if (page && !page.isClosed()) {
        if (await accessNotice(page).isVisible().catch(() => false)) accessPaused = true;
      }
      if (accessPaused) {
        await writeFile(loginRequiredFile,"Выполните ручной вход после восстановления доступа.\n",{mode:0o600})
          .catch(error => logFailure("Не удалось сохранить признак паузы в личной папке VFS.",error));
        logFailure("Вход требует внимания. Обработка кабинета приостановлена. После восстановления доступа войдите вручную и перезапустите воркер.", error);
      } else {
        logFailure("Форма не подготовлена. Проверьте выбранное время и подписи полей.", error);
      }
      if (browser) await browser.close().catch(() => {});
      occupied = false;
      if (!accessPaused && error.code === "SLOT_CLOSED") return { status: "unavailable", bookingCreated: false };
      throw error;
    } finally {
      signal?.removeEventListener("abort", close);
    }
  },
  async notifyReview(_applicant, details) {
    pilotEvent("NOTIFY_OWNER");
    try {
      const owner = process.env.BOOKING_OWNER_ID;
      const photo = await currentReviewPhoto(activeReview, reviewFile(details));
      const fetchImpl = process.env.VFS_PILOT_TELEGRAM_WINDOWS === "1"
        ? (await import("./vfs_pilot_telegram.mjs")).windowsTelegramRequest : undefined;
      await telegramReviewPhoto({ owner, botToken: process.env.BOOKING_INTAKE_BOT_TOKEN, fetchImpl }, owner, photo);
    } catch (error) {
      logFailure("Не удалось подтвердить отправку снимка владельцу.", error);
      throw error;
    }
  },
  // A review screen or an operator's click is not an official receipt.
  async readConfirmation() { return null; },
};

export default { intake };
