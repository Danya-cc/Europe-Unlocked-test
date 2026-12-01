"use strict";

const cities = { moscow: "Москва", spb: "Санкт-Петербург", ekb: "Екатеринбург" };
const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const statuses = {
  searching: "Идёт поиск", attempting: "Запрос в VFS", needs_action: "Предложено окно",
  confirmed: "PDF ожидает отправки", delivering: "Отправляем PDF",
  delivered: "PDF доставлен", stopped: "Поиск остановлен", expired: "Период завершён"
};
const attention = new Set(["needs_action", "uncertain", "confirmed"]);
const view = document.querySelector("#view");
const notice = document.querySelector("#message");
let token, section = "all", active = null, sequence = 0;
let providerEnabled = false, feedConfigured = false, vfsLogin;
let visibleVersion = "", refreshing = false, sessionExpired = false;

function el(tag, value, className) {
  const e = document.createElement(tag);
  if (value !== undefined) e.textContent = value;
  if (className) e.className = className;
  return e;
}
function template(id) { return document.querySelector("#" + id).content.firstElementChild.cloneNode(true); }
function message(text = "") { notice.textContent = text; notice.hidden = !text; }
function showError(error) { message(error.message || "Не удалось выполнить действие."); notice.scrollIntoView({ block: "nearest" }); }
function button(label, action, kind = "secondary") {
  const b = el("button", label, kind);
  b.type = "button";
  b.addEventListener("click", () => run(b, action));
  return b;
}
async function run(control, action) {
  control.disabled = true;
  message();
  try { await action(); } catch (e) { showError(e); } finally { control.disabled = false; }
}
function formatDate(s) { return s ? s.split("-").reverse().join(".") : "—"; }
function statusText(r) {
  if (r.status === "uncertain") return r.hasDocument ? "Проверьте доставку PDF" : "Сверьте запись в VFS";
  return statuses[r.status];
}
function title(record) { return record.criteria.applicants.map(p => p.firstName + " " + p.lastName).join(", "); }
function cityText(codes) { return codes.map(c => cities[c]).join(", "); }
function windowText(slot) { return cities[slot.city] + " · " + formatDate(slot.date) + " в " + slot.time + " (местное время)"; }
function timeRange(c) { return formatDate(c.dateFrom) + " – " + formatDate(c.dateTo) + ", " + c.timeFrom + "–" + c.timeTo; }
function checkedAt(r) { return r.checkedAt ? new Date(r.checkedAt).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" }) + " (ваше время)" : "Пока нет"; }

async function request(path, method = "GET", data) {
  const headers = {};
  if (token) headers.authorization = "Bearer " + token;
  let body = data;
  if (data !== undefined && !(data instanceof FormData)) {
    body = JSON.stringify(data);
    headers["content-type"] = "application/json";
  }
  let response;
  try { response = await fetch(path, { method, headers, body, cache: "no-store", credentials: "omit" }); }
  catch { throw new Error("Связь прервалась. Обновите карточку, чтобы проверить результат."); }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || "Не удалось получить ответ сервера.");
    error.status = response.status;
    throw error;
  }
  return result;
}

function select(sectionName, id = null) {
  sequence++;
  section = sectionName;
  active = id;
  view.replaceChildren();
  visibleVersion = "";
  message();
  for (const b of document.querySelectorAll("[data-nav]")) {
    if (b.dataset.nav === sectionName) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  view.focus({ preventScroll: true });
}
function guide() {
  const node = template("guide");
  node.querySelector("[data-vfs]").href = vfsLogin;
  node.querySelector(".integration").textContent = providerEnabled
    ? "Подключён серверный модуль оператора. Автоматическая попытка возможна только при вашем выборе и совпадении всех условий."
    : "Автоматическая запись VFS не подключена. Для записи откройте официальный кабинет и затем приложите полученный PDF здесь.";
  node.querySelector(".source").textContent = feedConfigured
    ? "Поиск использует свежие проверенные сведения о местах. Последняя успешная проверка указана в карточке."
    : "Источник проверенных сведений о местах не настроен. Заявку можно сохранить и проверить даты самостоятельно в кабинете.";
  return node;
}
async function records() {
  const response = await request("/api/applications");
  providerEnabled = response.providerEnabled;
  feedConfigured = response.feedConfigured;
  vfsLogin = response.vfsLogin;
  return response.records;
}
function listVersion(items) {
  return items.map(r => r.id + ":" + r.revision).join("|");
}
function renderList(items) {
  visibleVersion = listVersion(items);
  const heading = section === "attention" ? "Требуют внимания" : "Мои заявки";
  const shown = section === "attention" ? items.filter(r => attention.has(r.status)) : items;
  const group = el("div", undefined, "cards");
  for (const r of shown) {
    const card = el("article", undefined, "card");
    card.append(el("span", statusText(r), "status"), el("h3", title(r)), el("p", cityText(r.criteria.cities)),
      el("p", timeRange(r.criteria)), button("Открыть заявку", () => openCard(r.id)));
    group.append(card);
  }
  if (!shown.length) {
    const box = el("div", undefined, "empty");
    box.append(el("h3", section === "attention" ? "Действий пока не требуется" : "Заявок пока нет"),
      el("p", section === "attention" ? "Здесь появятся заявки, для которых нужно проверить запись или отправку документа." : "Создайте заявку, чтобы сохранить участников и удобные даты приёма."));
    if (section === "all") box.append(button("Создать заявку", () => formView(), "primary"));
    group.append(box);
  }
  const head = el("div", undefined, "section-head");
  head.append(el("h2", heading), button("Обновить", () => openList(section), "text-button"));
  view.replaceChildren(head, group, guide());
}
async function openList(name = "all") {
  select(name);
  const current = sequence;
  view.append(el("p", "Загружаем заявки…"));
  const list = await records();
  if (sequence === current) renderList(list);
}
function details(pairs) {
  const dl = el("dl");
  for (const [key, value] of pairs) dl.append(el("dt", key), el("dd", value));
  return dl;
}

async function openCard(id) {
  select("card", id);
  const current = sequence;
  view.append(el("p", "Загружаем карточку…"));
  const r = await request("/api/applications/" + id);
  if (current === sequence) renderCard(r);
}
function renderCard(r) {
  visibleVersion = String(r.revision);
  const c = r.criteria;
  const top = el("div", undefined, "section-head");
  top.append(el("h2", "Карточка заявки"), button("Обновить", () => openCard(r.id), "text-button"));
  const card = el("article", undefined, "panel");
  card.append(el("span", statusText(r), "status"), el("h3", title(r)));
  if (r.note) card.append(el("p", r.note, "note"));
  else if (r.status === "searching") card.append(el("p", "Ожидает первой проверки."));
  const pairs = [["Центры", cityText(c.cities)], ["Период и часы", timeRange(c)],
    ["Дни недели", c.weekdays.map(d => weekdays[d - 1]).join(", ")],
    ["Исключённые даты", c.excludedDates.length ? c.excludedDates.map(formatDate).join(", ") : "Нет"],
    ["Режим", c.mode === "auto" ? "Разрешена автоматическая попытка" : "Проверка в кабинете"],
    ["Контактная почта", c.email], ["Последние проверенные данные", checkedAt(r)]];
  if (r.slot) {
    const slotLabel = r.hasDocument ? "Подтверждённый приём" : ["uncertain", "attempting"].includes(r.status) ? "Окно попытки записи" : "Найденное окно";
    pairs.push([slotLabel, windowText(r.slot)]);
  }
  if (r.reference) pairs.push(["Номер подтверждения", r.reference]);
  card.append(details(pairs));
  const actions = el("div", undefined, "actions");
  async function change(action, fields = {}) {
    const current = sequence;
    const record = await request("/api/applications/" + r.id + "/" + action, "POST", { revision: r.revision, ...fields });
    if (current === sequence) {
      section = "card";
      renderCard(record);
      view.focus({ preventScroll: true });
    }
  }
  function ask(label, question, approval, action, fields) {
    const trigger = button(label, () => {
      section = "decision";
      sequence++;
      const group = el("fieldset", undefined, "decision");
      const cancel = button("Отмена", () => {
        section = "card";
        group.remove();
        actions.hidden = false;
        trigger.focus();
      });
      const accept = button(approval, async () => {
        cancel.disabled = true;
        try { await change(action, fields); } finally { cancel.disabled = false; }
      }, "primary");
      const controls = el("div", undefined, "actions");
      controls.append(accept, cancel);
      group.append(el("legend", question), controls);
      actions.hidden = true;
      card.append(group);
      cancel.focus();
    });
    return trigger;
  }
  if (["searching", "needs_action"].includes(r.status) && !r.hasDocument) {
    actions.append(button("Изменить условия", () => formView(r)),
      ask("Остановить поиск", "Остановить поиск по этой заявке?", "Подтвердить остановку", "stop"));
  }
  if (["searching", "needs_action", "uncertain", "expired"].includes(r.status) && !r.hasDocument) {
    actions.append(button("Приложить подтверждение VFS", () => confirmView(r), "primary"));
  }
  if (r.status === "uncertain" && !r.hasDocument) {
    actions.append(ask("Проверила в VFS — записи нет", "Вы лично проверили всех участников в официальном кабинете VFS и убедились, что запись отсутствует? Заявка будет остановлена.",
      "Подтвердить отсутствие записи", "reconcile-absent", { attested: true }));
  }
  if (["confirmed", "uncertain"].includes(r.status) && r.hasDocument) {
    actions.append(r.status === "uncertain"
      ? ask("Проверила чат, повторить отправку", "Первый PDF мог дойти. Вы проверили личный чат и хотите отправить ещё один экземпляр?",
        "Повторно отправить PDF", "send")
      : button("Отправить сохранённый PDF", () => change("send"), "primary"));
  }
  card.append(actions);
  view.replaceChildren(top, card, guide());
}

function formView(r) {
  select(r ? "edit" : "new", r?.id);
  const c = r?.criteria;
  const form = template("criteria");
  const f = form.elements;
  const requestKey = crypto.randomUUID();
  const applicants = form.querySelector("[data-applicants]");
  function numberPeople() {
    [...applicants.children].forEach((person, index) => {
      person.querySelector("legend").textContent = "Заявитель " + (index + 1);
      person.querySelector("[data-remove]").hidden = applicants.children.length === 1;
    });
  }
  function addPerson(values = {}) {
    const person = template("applicant");
    for (const input of person.querySelectorAll("input")) input.value = values[input.name] || "";
    person.querySelector("[data-remove]").onclick = () => { person.remove(); numberPeople(); };
    applicants.append(person);
    numberPeople();
  }
  for (const p of c?.applicants || [{}]) addPerson(p);
  form.querySelector("[data-add]").onclick = () => {
    addPerson();
    applicants.lastElementChild.querySelector("input").focus();
  };
  for (const name of ["dateFrom", "dateTo", "email"]) f[name].value = c?.[name] || "";
  f.timeFrom.value = c?.timeFrom || "00:00";
  f.timeTo.value = c?.timeTo || "23:59";
  for (const input of form.querySelectorAll('[name="cities"]')) input.checked = c?.cities.includes(input.value) || false;
  if (c) f.mode.value = c.mode;
  weekdays.forEach((day, i) => {
    const label = el("label");
    const input = el("input");
    input.type = "checkbox"; input.name = "weekdays"; input.value = String(i + 1); input.checked = c ? c.weekdays.includes(i + 1) : true;
    label.append(input, day);
    form.querySelector("[data-weekdays]").append(label);
  });
  const excluded = new Set(c?.excludedDates);
  function renderExcluded() {
    const box = form.querySelector("[data-exclusions]");
    box.replaceChildren();
    for (const date of [...excluded].sort()) box.append(button(formatDate(date) + " ×", () => {
      excluded.delete(date); renderExcluded();
    }, "chip"));
  }
  function addExcluded() {
    if (f.excludeDate.value) { excluded.add(f.excludeDate.value); f.excludeDate.value = ""; renderExcluded(); }
  }
  form.querySelector("[data-exclude]").onclick = addExcluded;
  renderExcluded();
  form.querySelector("[data-mode-hint]").textContent = providerEnabled
    ? "Платные дополнительные услуги не включаются. При неопределённом результате проверьте кабинет."
    : "Сейчас оба режима требуют личного входа в VFS. Автоматическая запись доступна только при подключении разрешённого интерфейса оператора.";
  if (r) form.querySelector("[data-save]").textContent = "Сохранить изменения";
  form.querySelector("[data-cancel]").onclick = () => (r ? openCard(r.id) : openList()).catch(showError);
  form.onsubmit = e => {
    e.preventDefault();
    run(form.querySelector("[data-save]"), async () => {
      addExcluded();
      const checked = name => [...form.querySelectorAll('input[name="' + name + '"]:checked')].map(i => i.value);
      if (!checked("cities").length || !checked("weekdays").length) throw new Error("Выберите хотя бы один город и один день недели.");
      const criteria = { email: f.email.value, dateFrom: f.dateFrom.value, dateTo: f.dateTo.value, timeFrom: f.timeFrom.value, timeTo: f.timeTo.value,
        mode: f.mode.value, cities: checked("cities"), weekdays: checked("weekdays").map(Number), excludedDates: [...excluded].sort(),
        applicants: [...applicants.children].map(p => Object.fromEntries([...p.querySelectorAll("input")].map(i => [i.name, i.value.trim()]))) };
      const record = r ? await request("/api/applications/" + r.id, "PATCH", { criteria, revision: r.revision })
        : await request("/api/applications", "POST", { criteria, requestKey });
      select("card", record.id);
      renderCard(record);
    });
  };
  view.append(el("h2", r ? "Изменить условия" : "Новая заявка"), guide(), form);
}

function confirmView(r) {
  select("confirm", r.id);
  const form = template("confirm");
  const f = form.elements;
  f.city.add(new Option("Выберите город", ""));
  for (const city of r.criteria.cities) f.city.add(new Option(cities[city], city));
  if (r.slot) { f.city.value = r.slot.city; f.date.value = r.slot.date; f.time.value = r.slot.time; }
  for (const p of r.criteria.applicants) form.querySelector("[data-group]").append(el("li",
    p.firstName + " " + p.lastName + " · паспорт " + p.passport + " · " + formatDate(p.birthDate)));
  form.querySelector("[data-cancel]").onclick = () => openCard(r.id).catch(showError);
  form.onsubmit = e => {
    e.preventDefault();
    run(form.querySelector('[type="submit"]'), async () => {
      const pdf = f.document.files[0];
      if (!pdf || pdf.size > 10 * 1024 * 1024) throw new Error("Выберите PDF размером до 10 МБ.");
      const payload = new FormData();
      payload.set("details", JSON.stringify({ revision: r.revision, reference: f.reference.value, attested: f.attested.checked,
        slot: { city: f.city.value, date: f.date.value, time: f.time.value, category: "tourism-standard", places: r.criteria.applicants.length } }));
      payload.set("document", pdf);
      const record = await request("/api/applications/" + r.id + "/confirm", "POST", payload);
      select("card", record.id);
      renderCard(record);
    });
  };
  view.append(el("h2", "Приём в визовом центре"), form);
}

async function refreshVisible() {
  if (document.hidden || refreshing || sessionExpired || !token || !["all", "attention", "card"].includes(section)) return;
  const current = sequence;
  refreshing = true;
  try {
    if (section === "card") {
      const record = await request("/api/applications/" + active);
      if (sequence === current && visibleVersion !== String(record.revision)) renderCard(record);
    } else {
      const items = await records();
      if (sequence === current && visibleVersion !== listVersion(items)) renderList(items);
    }
  } catch (error) {
    if (sequence === current) {
      if (error.status === 401) sessionExpired = true;
      showError(error);
    }
  } finally { refreshing = false; }
}
async function start() {
  const telegram = window.Telegram?.WebApp;
  telegram?.ready();
  telegram?.expand();
  const initData = telegram?.initData;
  if (!initData) throw new Error("Чтобы открыть кабинет, отправьте /start в личном чате с ботом и нажмите «Открыть мои заявки».");
  const storageKey = "booking-session:" + new URLSearchParams(initData).get("hash");
  try { token = sessionStorage.getItem(storageKey); } catch { /* Storage can be disabled in an embedded browser. */ }
  let list;
  if (token) {
    try { list = await records(); } catch (e) { if (e.status !== 401) throw e; token = null; }
  }
  if (!token) {
    token = (await request("/api/session", "POST", { initData })).token;
    try { sessionStorage.setItem(storageKey, token); } catch { /* The open page still has the session. */ }
    list = await records();
  }
  document.querySelector("#workspace").hidden = false;
  select("all");
  renderList(list);
  window.setInterval(refreshVisible, 30000);
  document.addEventListener("visibilitychange", refreshVisible);
  for (const b of document.querySelectorAll("[data-nav]")) b.onclick = () => run(b, () =>
    b.dataset.nav === "new" ? formView() : openList(b.dataset.nav));
}

start().catch(showError).finally(() => { document.querySelector("#loading").hidden = true; });
