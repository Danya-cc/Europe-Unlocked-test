import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dashboardBookingControl, saveSession, signInFromVault, vfsRoot } from "../../applicant/vfs_auth.mjs";
import { openBrowser } from "../../applicant/worker_runtime.mjs";
import { readDemoCalendar } from "../../applicant/vfs_parser.mjs";
import { checkSessionFiles, currentReviewPhoto, fillToReview, inspectVisitPage } from "../../applicant/vfs_filler.mjs";
import { telegramReviewPhoto } from "../../server.mjs";

test("local response listener observes JSON once and handles an access error", async t => {
  let status = 200;
  let requests = 0;
  const server = createServer((req, res) => {
    if (req.url === "/calendar-demo.json") {
      requests++;
      res.writeHead(status, { "content-type": "application/json" });
      return res.end(JSON.stringify({ dates: ["2031-01-20"] }));
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end('<script>fetch("/unrelated.json"); fetch("/calendar-demo.json")</script>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port;
  assert.deepEqual(await readDemoCalendar(origin), { dates: ["2031-01-20"] });
  status = 403;
  await assert.rejects(readDemoCalendar(origin), { code: "HTTP_403" });
  assert.equal(requests, 2);
  await assert.rejects(readDemoCalendar("https://example.org"), /локальный/);
});

test("Vault login fills the official form once and leaves a disabled sign-in button to the owner", async t => {
  const browser = await openBrowser({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const form = '<meta charset="utf-8"><input type="email"><input type="password"><button onclick="window.clicks++">Войти</button><script>window.clicks=0</script>';
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: form }));
  const credentials = { email: "owner@example.invalid", password: "local-fixture-only" };
  let reads = 0;
  const load = async () => { reads++; return credentials; };
  for (const url of ["https://example.invalid/rus/ru/fra/login", vfsRoot + "register"]) {
    await page.goto(url);
    await assert.rejects(signInFromVault(page, load), { code: "VFS_LOGIN_PAGE_CHANGED" });
  }
  assert.equal(reads, 0);
  for (const disabled of [false, true]) {
    await page.goto(vfsRoot + "login");
    await page.getByRole("button").evaluate((button, state) => { button.disabled = state; }, disabled);
    await signInFromVault(page, load);
    assert.equal(await page.locator("input[type=email]").inputValue(), credentials.email);
    assert.equal(await page.locator("input[type=password]").inputValue(), credentials.password);
    assert.equal(await page.evaluate(() => window.clicks), disabled ? 0 : 1);
  }
  assert.equal(reads, 2);
});

test("manual session storage survives reopening a local test context", async t => {
  const dir = await mkdtemp(join(tmpdir(), "booking-session-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const browser = await openBrowser({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const dashboard = await context.newPage();
  await dashboard.setContent('<button>Записаться на прием</button><a href="#">Выйти</a>');
  assert.equal(await dashboardBookingControl(dashboard).innerText(), "Записаться на прием");
  await context.addCookies([{ name: "test_only", value: "local", url: "http://127.0.0.1/" }]);
  const path = join(dir, "auth.json");
  await saveSession(context, path);
  await saveSession(context, path);
  const reopened = await browser.newContext({ storageState: path });
  assert.equal((await reopened.cookies("http://127.0.0.1/"))[0].value, "local");
  const pause = join(dir,"login-required");
  await checkSessionFiles(path,pause);
  await writeFile(pause,"paused");
  await assert.rejects(checkSessionFiles(path,pause),{code:"OWNER_LOGIN_REQUIRED"});
});

const visit = { city:"perm", category:"Краткосрочная виза", subcategory:"Другие краткосрочные визы",
  date:"2031-01-20", time:"09:00", appointmentType:"standard" };
const people = ["012345670","012345671"].map((passport, i) => ({
  firstName:"TEST", lastName:"EXAMPLE", passport, sex:"Женский", birthDate:"2000-03-01", nationality:"Россия",
  expiresOn:"2035-02-01", phoneCountryCode:"7", phoneNumber:"900000000" + i, email:"person" + i + "@example.invalid",
}));

// Minimal accessible form to exercise the observed field order, not a copy of the portal.
async function demoForm(page, gridCalendar = false) {
  await page.setContent('<main></main>');
  await page.evaluate(gridCalendar => {
    const main = document.querySelector("main");
    window.saved = [];
    window.finalClicks = 0;
    const text = value => {
      const span = document.createElement("span");
      span.textContent = value;
      main.append(span);
      return span;
    };
    const control = (name, action, parent = main) => {
      const node = document.createElement("button");
      node.textContent = name;
      node.onclick = action;
      parent.append(node);
      return node;
    };
    const choices = (name, values) => {
      const trigger = control(name, () => {
        const list = document.createElement("div");
        list.id = "choices";
        list.setAttribute("role","listbox");
        for (const value of values) {
          control(value, () => { trigger.textContent = value; list.remove(); }, list).setAttribute("role","option");
        }
        document.body.append(list);
      });
      trigger.setAttribute("role","combobox");
      trigger.setAttribute("aria-label",name);
      trigger.setAttribute("aria-controls","choices");
      return trigger;
    };
    const centre = "Французский Сервисный Визовый Центр в Перми";
    function personForm() {
      main.replaceChildren();
      const separateCaptions = window.saved.length === 0;
      const placeholders = {"Имя":"Введите свое имя","Фамилия":"Пожалуйста, введите фамилию.",
        "Номер паспорта":"Введите номер паспорта","Электронная почта":"Введите адрес электронной почты"};
      for (const name of ["Имя","Фамилия","Дата рождения","Номер паспорта","Срок действия паспорта","Код страны","Контактный номер","Электронная почта"]) {
        const input = document.createElement("input");
        input.dataset.field = name;
        if (separateCaptions) {
          text(name + "*");
          if (placeholders[name]) input.placeholder = placeholders[name];
          if (name === "Дата рождения") input.id = "dateOfBirth";
          if (name === "Срок действия паспорта") input.id = "passportExpirtyDate";
        } else input.setAttribute("aria-label",name);
        if (name === "Код страны") input.placeholder = "44";
        if (name === "Контактный номер") input.placeholder = "012345648382";
        if (window.saved.length && ["Дата рождения", "Срок действия паспорта"].includes(name)) {
          input.readOnly = true;
          input.onclick = () => {
            const picker = document.createElement("ngb-datepicker");
            picker.innerHTML = '<select aria-label="Select year"><option>2000</option><option>2035</option></select>' +
              '<select aria-label="Select month"><option>2</option><option>3</option></select>';
            const [year, month] = picker.querySelectorAll("select");
            control("1", () => {
              input.value = "01/" + month.value.padStart(2,"0") + "/" + year.value;
              picker.remove();
            }, picker).setAttribute("role","gridcell");
            main.append(picker);
          };
        }
        main.append(input);
      }
      for (const [name, values] of [["Пол", ["Женский","Мужской"]], ["Текущее гражданство",
        [separateCaptions ? "RUSSIAN FEDERATION" : "Российская Федерация","Другая страна"]]]) {
        const trigger = choices(separateCaptions ? "Выбрать" : name, values);
        trigger.dataset.field = name;
        if (separateCaptions) {
          const section = document.createElement("div");
          main.append(section);
          section.append(text(name + "*"), trigger);
        }
      }
      if (window.checkWait) {
        main.querySelector('[data-field="Электронная почта"]').oninput = () => {
          const notice = text("Подождите 1 секунду, прежде чем сохранять свои данные и продолжать.");
          notice.id = "waiting-to-save";
          setTimeout(() => notice.remove(),400);
        };
      }
      control("Сохранить", () => {
        if (document.getElementById("waiting-to-save")) { window.earlySave = true; return; }
        const values = Object.fromEntries([...main.querySelectorAll("[data-field]")].map(el =>
          [el.dataset.field, el.tagName === "INPUT" ? el.value : el.textContent]));
        window.saved.push(values);
        main.replaceChildren();
        control("Добавить еще одного заявителя",personForm);
        control("Продолжить",calendar);
      });
    }
    function calendar() {
      main.replaceChildren();
      main.insertAdjacentHTML("beforeend",'<label><input type="radio">Выберите слот</label>');
      if (gridCalendar) {
        text("декабрь 2026 г.");
        const grid = document.createElement("table");
        grid.setAttribute("role", "grid");
        main.append(grid);
        const days = grid.insertRow();
        const times = document.createElement("section");
        main.append(times);
        const next = control("Продолжить", review);
        next.disabled = true;
        window.openedDays = [];
        for (const [day, time] of [[15, "09:00"], [16, null], [21, "09:45"]]) {
          const cell = days.insertCell();
          cell.setAttribute("role", "gridcell");
          cell.setAttribute("aria-label", day + " декабря 2026 г.");
          const number = document.createElement("span");
          number.textContent = String(day);
          cell.append(number);
          if (time) number.style.cssText = "color:teal;border:2px solid";
          cell.onclick = () => {
            window.openedDays.push(day);
            if (!time) return;
            window.chosen = null;
            next.disabled = true;
            setTimeout(() => {
              window.reviewDate = day + "/12/2026";
              times.innerHTML = '<select aria-label="Выберите время записи" id="period"><option>Все</option></select>' +
                '<table><tr><td>' + time + '</td><td><label><input type="radio">Выбрать</label></td></tr></table>';
              const radio = times.querySelector("input");
              radio.setAttribute("aria-label", "Выбрать Время " + time);
              radio.onchange = () => {
                radio.setAttribute("aria-label", "Выбрано Время " + time);
                window.chosen = time;
                next.disabled = false;
              };
            }, 150);
          };
        }
        return;
      }
      const month = text("декабрь 2030 г.");
      control("Следующий месяц",() => {
        month.textContent="январь 2031 г.";
        control("20",() => {
          for (const time of window.testTimes ?? ["09:00"]) {
            const row = document.createElement("div");
            row.setAttribute("role","row");
            row.innerHTML="<span>"+time+"</span>";
            main.append(row);
            control("Выбрать",() => {
              window.chosen = time;
              return window.autoReview ? review() : control("Продолжить",review);
            },row);
          }
        });
      });
    }
    function review() {
      main.innerHTML="<h1>Детали и оплата</h1>";
      for (const value of [centre,"Краткосрочная виза","Другие краткосрочные визы"]) text(value);
      window.saved.forEach((entry,i) => {
        const value = text(entry["Номер паспорта"]);
        value.hidden=true;
        control("Заявитель " + (i + 1), () => { value.hidden = !value.hidden; });
      });
      main.insertAdjacentHTML("beforeend","<section><p>Тип записи</p><p>Стандартная</p><p>Дата</p><p>"+(window.reviewDate ?? "20/01/2031")+"</p><p>Время</p><p>"+window.chosen+"</p></section>");
      main.insertAdjacentHTML("beforeend",'<label><input type="checkbox">Я принимаю Условия использования</label>');
      control("Оплата в визовом центре",() => { window.finalClicks++; });
      control("Продолжить",() => { window.finalClicks++; });
    }
    choices("Выберите свой центр приложений",[centre]);
    choices("Выберите категорию записи",["Краткосрочная виза"]);
    choices("Выберите подкатегорию",["Другие краткосрочные визы"])
      .setAttribute("aria-label","Выберите свой Центр приложений* 20 Центры");
    text("Ближайший доступный слот для 1 заявителей : " + (gridCalendar ? "15/12/2026" : "18/01/2031"));
    control("Продолжить",personForm);
  }, gridCalendar);
}

test("Perm calendar reads fresh times for each gridcell and stops before terms and payment", async t => {
  const dir = await mkdtemp(join(tmpdir(), "booking-perm-grid-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const browser = await openBrowser({headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  const path = join(dir, "review.png");
  const applicants = people.slice(0, 1);
  await demoForm(page, true);
  await fillToReview(page, {slot:{...visit, date:"2026-12-15", time:"09:00"}, applicants}, path);
  assert.equal(await page.evaluate(() => window.finalClicks), 0);
  assert.equal(await page.getByRole("checkbox").isChecked(), false);
  await demoForm(page, true);
  const offers = [];
  const search = {...visit, people:1, requestId:"123", dateFrom:"2026-12-15", dateTo:"2026-12-21", timeFrom:"09:00", timeTo:"10:00"};
  const result = await inspectVisitPage(page, {
    search, loadGroup:async () => applicants,
    offerTime:async (when, prepare) => {
      offers.push(when);
      if (when.date === "2026-12-15") return "searching";
      const review = await prepare({requestId:"123", slot:{...visit,...when}, applicants});
      assert.equal(review.status, "awaiting_user");
      return "needs_action";
    },
  }, () => path);
  assert.equal(result, "needs_action");
  assert.deepEqual(offers, [{date:"2026-12-15", time:"09:00"}, {date:"2026-12-21", time:"09:45"}]);
  assert.deepEqual(await page.evaluate(() => window.openedDays), [15,21]);
  assert.equal(await page.getByRole("checkbox").isChecked(), false);
  assert.equal(await page.evaluate(() => window.finalClicks), 0);
});

test("the date hint opens the group form and a later eligible day and time reach review", async t => {
  const dir = await mkdtemp(join(tmpdir(),"booking-day-test-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const browser = await openBrowser({headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  const search = {...visit,requestId:"123",people:2,dateFrom:"2031-01-19",dateTo:"2031-01-21",timeFrom:"10:00",timeTo:"11:00"};
  const checked = [];
  const options = {search,loadGroup:async()=>people,offerTime:async (when,prepare)=>{
    checked.push(when);
    const result = await prepare({requestId:search.requestId,slot:{...search,...when},applicants:people});
    assert.deepEqual(result.passports,people.map(p=>p.passport));
    return "needs_action";
  }};
  await demoForm(page);
  await page.evaluate(()=>{window.testTimes=["09:00","10:30","11:15"];});
  const path = () => join(dir,"ready.png");
  assert.equal(await inspectVisitPage(page,options,path),"needs_action");
  assert.deepEqual(checked,[{date:"2031-01-20",time:"10:30"}]);
  assert.equal(await page.evaluate(()=>window.finalClicks),0);
  await demoForm(page);
  assert.equal(await inspectVisitPage(page,{...options,loadGroup:()=>assert.fail("Unexpected passport read"),
    search:{...search,dateTo:"2031-01-17"}},path),"no_match");
  assert.equal(await page.evaluate(()=>window.saved.length),0);
  await demoForm(page);
  await page.evaluate(()=>{window.testTimes=["09:00","11:15"];});
  assert.equal(await inspectVisitPage(page,{...options,offerTime:()=>assert.fail("Outside time range")},path),"no_match");
  assert.equal(await page.evaluate(()=>window.finalClicks),0);
  await demoForm(page);
  await page.getByText(/^Ближайший доступный слот/).evaluate(el => { el.textContent = "Аккаунт заблокирован"; });
  await assert.rejects(inspectVisitPage(page,{...options,loadGroup:()=>assert.fail("Blocked cabinet")},path),
    {code:"OWNER_LOGIN_REQUIRED"});
});

test("two profiles reach review, exact slot selected, PNG sent only to owner, final click stays manual", async t => {
  const dir = await mkdtemp(join(tmpdir(),"booking-review-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const browser = await openBrowser({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  await demoForm(page);
  const path = join(dir,"ready.png");
  await page.evaluate(() => { window.checkWait = true; });
  const passports = await fillToReview(page,{slot:visit,applicants:people},path);
  assert.equal(await page.evaluate(()=>Boolean(window.earlySave)),false);
  assert.deepEqual(passports,people.map(p=>p.passport));
  const saved = await page.evaluate(() => window.saved);
  for (const [i, person] of people.entries()) {
    assert.deepEqual(saved[i], {"Имя":person.firstName,"Фамилия":person.lastName,"Дата рождения":"01/03/2000",
      "Номер паспорта":person.passport,"Срок действия паспорта":"01/02/2035","Код страны":"7",
      "Контактный номер":person.phoneNumber,"Электронная почта":person.email,"Пол":"Женский",
      "Текущее гражданство":i === 0 ? "RUSSIAN FEDERATION" : "Российская Федерация"});
  }
  assert.equal(await page.evaluate(() => window.finalClicks),0);
  const png = await readFile(path);
  assert.deepEqual(await currentReviewPhoto({page,path},path),png);
  await assert.rejects(currentReviewPhoto(undefined,path),{code:"REVIEW_CLOSED"});
  assert.equal(png.subarray(1,4).toString(),"PNG");
  const owner="12345";
  let calls=0;
  const config={owner,botToken:"local",fetchImpl:async(url,{body})=>{
    calls++;
    assert.equal(new URL(url).pathname,"/botlocal/sendPhoto");
    assert.equal(body.get("chat_id"),owner);
    assert.equal(body.get("caption"),"Форма заполнена. Проверьте и нажмите кнопку");
    assert.deepEqual(Buffer.from(await body.get("photo").arrayBuffer()),png);
    return Response.json({ok:true,result:{message_id:1,chat:{id:Number(owner),type:"private"},photo:[{file_id:"local-file"}]}});
  }};
  await assert.rejects(telegramReviewPhoto(config,"23456",png));
  await telegramReviewPhoto(config,owner,png);
  assert.equal(calls,1);
  await demoForm(page);
  await assert.rejects(currentReviewPhoto({page,path},path),{code:"REVIEW_CLOSED"});
  await page.evaluate(() => { window.autoReview = true; });
  await fillToReview(page,{slot:visit,applicants:people.slice(0,1)},join(dir,"automatic-review.png"));
  assert.equal(await page.evaluate(() => window.finalClicks),0);
  await demoForm(page);
  await assert.rejects(fillToReview(page,{slot:{...visit,time:"10:30"},applicants:people.slice(0,1)},join(dir,"missing.png")));
  assert.equal(await page.evaluate(() => window.finalClicks),0);
  await assert.rejects(readFile(join(dir,"missing.png")),{code:"ENOENT"});
});

test("test worker rejects a different project before opening a database connection", async () => {
  const { readVaultConnection } = await import("../../applicant/vfs_auth.mjs");
  await assert.rejects(readVaultConnection("postgresql://booking_vfs_owner_login.other:fake@aws-1-eu-central-1.pooler.supabase.com:5432/postgres"),
    {code:"VFS_LOCAL_DB_MISMATCH"});
});

test("manual login waits for the dashboard and leaves credentials to the owner", async () => {
  const { loginToDashboard } = await import("../../applicant/vfs_auth.mjs");
  let observed = false;
  const button = {or(){ return this; }, async waitFor(){ observed = true; }};
  const page = {
    async goto(url){ assert.equal(url,vfsRoot+"login"); return {status:()=>200}; },
    getByText(){ return {first:()=>({waitFor:async()=>{throw Error("no challenge");}})}; },
    async waitForURL(check){ assert.equal(check(new URL(vfsRoot+"dashboard")),true); },
    url:()=>vfsRoot+"dashboard",
    getByRole(name){ assert.ok(["button","link"].includes(name)); return button; },
  };
  await loginToDashboard(page, {manual:true});
  assert.equal(observed, true);
});
