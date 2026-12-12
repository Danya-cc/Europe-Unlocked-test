import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";

const browser = [process.env.BOOKING_TEST_BROWSER, "/usr/bin/chromium", "/usr/bin/google-chrome",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"
].find(path => path && existsSync(path));

function setupFrame() {
  window.Telegram = { WebApp: { initData: "local-only", ready() {}, expand() {} } };
  window.mutations = [];
  const criteria = { cities: ["ekb"], applicants: [{ firstName: "Test", lastName: "Example" }],
    weekdays: [1], excludedDates: [], mode: "review", dateFrom: "2027-01-01", dateTo: "2027-01-12",
    timeFrom: "09:00", timeTo: "12:00", email: "test@example.test" };
  window.fixture = { id: "test", revision: 2, status: "needs_action", hasDocument: false, criteria };
  window.fetch = async (path, opts) => {
    if (path === "/api/session") return Response.json({ token: "local" });
    if (path === "/api/applications") return Response.json({ records: [window.fixture], vfsLogin: "https://example.test/" });
    if (opts.method === "POST") window.mutations.push([path, JSON.parse(opts.body)]);
    return Response.json(window.fixture);
  };
}

async function exerciseFrame() {
  try {
    const frame = document.querySelector("iframe").contentWindow;
    const all = () => [...frame.document.querySelectorAll("button")].filter(b => b.checkVisibility());
    const button = label => all().find(b => b.textContent === label);
    async function visibleButton(label) {
      for (let i = 0; i < 50 && !button(label); i++) await new Promise(r => setTimeout(r, 20));
      if (!button(label)) throw Error("missing button: " + label);
      return button(label);
    }
    async function click(label) {
      (await visibleButton(label)).click();
      await Promise.resolve();
    }
    await click("Открыть заявку");
    for (const [status, hasDocument, initial, approve, action] of [
      ["needs_action", false, "Остановить поиск", "Подтвердить остановку", "stop"],
      ["uncertain", false, "Проверила в VFS — записи нет", "Подтвердить отсутствие записи", "reconcile-absent"],
      ["uncertain", true, "Проверила чат, повторить отправку", "Повторно отправить PDF", "send"]
    ]) {
      Object.assign(frame.fixture, { status, hasDocument });
      await click("Обновить");
      await visibleButton(initial);
      if (status === "uncertain" && (button("Изменить условия") || button("Остановить поиск"))) throw Error("unsafe edit available");
      if (status === "needs_action" && !button("Изменить условия")) throw Error("manual proposal cannot be edited");
      await click(initial);
      const before = frame.mutations.length;
      await click("Отмена");
      if (frame.mutations.length !== before) throw Error("cancel mutated record");
      await click(initial);
      await click(approve);
      const mutation = frame.mutations[before];
      if (frame.mutations.length !== before + 1 || mutation[0] !== "/api/applications/test/" + action ||
          mutation[1].revision !== 2 || (action === "reconcile-absent" && mutation[1].attested !== true)) throw Error("incorrect confirmed mutation");
    }
    document.querySelector("output").textContent = "passed";
  } catch (error) { document.querySelector("output").textContent = error.message; }
}

test("card actions work in a sandboxed Telegram-style frame with an explicit inline confirmation and cancellation", {
  skip: !browser && "Set BOOKING_TEST_BROWSER to a Chromium or Edge executable"
}, async t => {
  const files = new URL("../public/", import.meta.url);
  const entry = (await readFile(new URL("index.html", files), "utf8")).replace("https://telegram.org/js/telegram-web-app.js", "/fixture.js");
  const content = {
    "/": ["text/html", '<!doctype html><meta charset=utf-8><output>pending</output><iframe sandbox="allow-scripts allow-same-origin" src="/frame"></iframe><script>document.querySelector("iframe").onload=' + exerciseFrame.toString() + '<' + '/script>'],
    "/frame": ["text/html", entry],
    "/fixture.js": ["text/javascript", "(" + setupFrame.toString() + ")()"],
    "/app.js": ["text/javascript", await readFile(new URL("app.js", files), "utf8")],
    "/style.css": ["text/css", await readFile(new URL("style.css", files), "utf8")]
  };
  const server = createServer((req, res) => {
    const [type, data] = content[req.url] || ["text/plain", ""];
    res.writeHead(content[req.url] ? 200 : 404, { "content-type": type + "; charset=utf-8" }).end(data);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const directory = resolve(tmpdir());
  const profile = await mkdtemp(join(directory, "eu-booking-ui-"));
  t.after(async () => {
    if (dirname(profile) === directory && basename(profile).startsWith("eu-booking-ui-")) {
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  const { stdout } = await promisify(execFile)(browser, ["--headless", "--disable-gpu", "--no-first-run",
    "--disable-background-networking", "--disable-sync", "--user-data-dir=" + profile, "--dump-dom",
    "--virtual-time-budget=10000", "http://127.0.0.1:" + server.address().port], { windowsHide: true, timeout: 30000 });
  assert.equal(/<output>([^<]*)<\/output>/.exec(stdout)?.[1], "passed");
});
