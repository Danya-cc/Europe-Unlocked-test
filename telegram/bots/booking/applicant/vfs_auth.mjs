import { chmod, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isMain, logFailure, openBrowser, pilotEvent } from "./worker_runtime.mjs";

export const vfsRoot = "https://visa.vfsglobal.com/rus/ru/fra/";
export const stateDir = resolve(process.env.VFS_STATE_DIR || join(
  process.env.LOCALAPPDATA || process.env.XDG_STATE_HOME || homedir(), ".europe-unlocked-test", "vfs"
));
export const authFile = join(stateDir, "auth.json");
export const loginRequiredFile = join(stateDir, "login-required");

export function dashboardBookingControl(page) {
  const name = /^(?:записаться на при[её]м|начать новую запись|новая запись|новое бронирование|start new booking)$/i;
  return page.getByRole("button", { name }).or(page.getByRole("link", { name }));
}

export async function saveSession(context, file = authFile) {
  const directory = dirname(file);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(directory, ".login-"));
  try {
    const snapshot = join(temp, "auth.json");
    await context.storageState({ path: snapshot, indexedDB: true });
    await chmod(snapshot, 0o600);
    await rename(snapshot, file);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

const loginRole = "booking_vfs_owner_login";
const runFile = promisify(execFile);

export async function readVaultConnection(configured = process.env.TEST_VFS_OWNER_DATABASE_URL) {
  const url = configured ? new URL(configured) : null;
  if (url && (url.username !== loginRole + ".glhdadrnivtjmtpyahem" || !url.hostname.endsWith(".pooler.supabase.com"))) {
    throw Object.assign(new Error("Only the test project is allowed"), {code:"VFS_LOCAL_DB_MISMATCH"});
  }
  if (url?.password) {
    return { uri: configured, ssl: { rejectUnauthorized: true } };
  }
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA) {
    throw Object.assign(new Error(), { code: "BOOKING_DATABASE_URL_MISSING" });
  }
  const folder = join(process.env.LOCALAPPDATA, ".europe-unlocked-test", "vfs");
  const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const command = [
    "$ErrorActionPreference='Stop'",
    "Import-Module ([IO.Path]::Combine($PSHOME,'Modules','Microsoft.PowerShell.Security','Microsoft.PowerShell.Security.psd1'))",
    "$encoded=[IO.File]::ReadAllText($env:VFS_LOCAL_DB_FILE)",
    "$secret=ConvertTo-SecureString -String $encoded",
    "[Console]::Write([Net.NetworkCredential]::new('', $secret).Password)",
  ].join(";");
  let stored;
  try {
    const result = await runFile(powershell, ["-NoProfile", "-NonInteractive", "-Command", command], {
      windowsHide: true, timeout: 10_000,
      env: { ...process.env, VFS_LOCAL_DB_FILE: join(folder, "owner-database.dpapi") },
    });
    stored = new URL(result.stdout.trim());
  } catch {
    throw Object.assign(new Error(), { code: "VFS_LOCAL_DB_UNAVAILABLE" });
  }
  const address = new URL(stored);
  address.password = "";
  if (!stored.password || stored.username !== loginRole + ".glhdadrnivtjmtpyahem" || !stored.hostname.endsWith(".pooler.supabase.com") || (url && address.href !== url.href)) {
    throw Object.assign(new Error(), { code: "VFS_LOCAL_DB_MISMATCH" });
  }
  return { uri: stored.href, ssl: {
    rejectUnauthorized: true, ca: await readFile(join(folder, "supabase-ca.crt"), "utf8"),
  } };
}

async function readVaultLogin(connection) {
  const { default: postgres } = await import("postgres");
  const sql = postgres(connection.uri, {
    max: 1, prepare: false, ssl: connection.ssl, connect_timeout: 12, onnotice() {},
  });
  try {
    const restricted = new URL(connection.uri).username.split(".")[0] === loginRole;
    const rows = restricted ? await sql`select name, decrypted_secret from vfs_owner_auth.read_login()`
      : await sql`select name, decrypted_secret from vault.decrypted_secrets
      where name in ('vfs_france_login_email', 'vfs_france_login_password')`;
    const values = new Map(rows.map(row => [row.name, row.decrypted_secret]));
    const email = values.get("vfs_france_login_email")?.trim();
    const password = values.get("vfs_france_login_password");
    if (!email || !password) throw Object.assign(new Error(), { code: "VFS_VAULT_LOGIN_INCOMPLETE" });
    return { email, password };
  } finally {
    await sql.end();
  }
}

const loginUrl = vfsRoot + "login";

export async function signInFromVault(page, loadLogin = async () => readVaultLogin(await readVaultConnection())) {
  const current = new URL(page.url());
  if (current.origin + current.pathname.replace(/\/$/, "") !== loginUrl) {
    throw Object.assign(new Error(), { code: "VFS_LOGIN_PAGE_CHANGED" });
  }
  const emailField = page.getByRole("textbox", { name: /электронн.*почт|e-?mail/i })
    .or(page.locator('input:is([type=email],[autocomplete=username],[autocomplete=email]):visible'));
  const passwordField = page.locator('input[type=password]:visible');
  await passwordField.waitFor({ timeout: 10 * 60_000 });
  const emailBox = await emailField.elementHandle({ timeout: 10_000 });
  const passwordBox = await passwordField.elementHandle({ timeout: 10_000 });
  // Keep the original document handles so a redirect cannot retarget a fill.
  const isLoginDocument = (node, expectedUrl) => node.ownerDocument === document && window === top
    && location.origin + location.pathname.replace(/\/$/, "") === expectedUrl;
  if (!await emailBox.evaluate(isLoginDocument, loginUrl) || !await passwordBox.evaluate(isLoginDocument, loginUrl)) {
    throw Object.assign(new Error(), { code: "VFS_LOGIN_PAGE_CHANGED" });
  }
  const { email, password } = await loadLogin();
  await emailBox.fill(email, { timeout: 10_000 });
  await passwordBox.fill(password, { timeout: 10_000 });
  const signIn = page.getByRole("button", { name: /^(?:войти|вход|sign in|log in|login)$/i });
  if (await signIn.count() !== 1 || !await signIn.isEnabled()) return;
  const button = await signIn.elementHandle({ timeout: 3_000 });
  if (await button.evaluate(isLoginDocument, loginUrl)) {
    try {
      await button.click({ timeout: 3_000 });
    } catch (error) {
      if (error.name !== "TimeoutError") throw error;
      // The owner can finish in the same window when the portal covers the control.
    }
  }
}

export async function loginToDashboard(page, connection) {
  pilotEvent("LOGIN_PAGE");
  const vault = Boolean(connection) && !connection.manual;
  const response = await page.goto(loginUrl, { waitUntil: "domcontentloaded" });
  if (response?.status() === 429) throw Object.assign(new Error(), {code:"VFS_ACCESS_PAUSED"});
  void page.getByText(/^(?:подтвердите капчу|confirm captcha|verify you are human)/i).first()
    .waitFor({ timeout: 10 * 60_000 })
    .then(() => {
      pilotEvent("MANUAL_CHECK");
      console.info("VFS показывает проверку для владельца в открытом окне.");
    })
    .catch(() => {});
  if (vault) {
    pilotEvent("LOGIN_FIELDS");
    await signInFromVault(page, () => readVaultLogin(connection));
    console.info("Поля входа заполнены. Ожидаю переход в кабинет.");
  }
  const dashboard = url => url.origin + url.pathname.replace(/\/$/, "") === vfsRoot + "dashboard";
  pilotEvent("WAIT_DASHBOARD");
  await page.waitForURL(dashboard, { timeout: 10 * 60_000 });
  await dashboardBookingControl(page).waitFor({ timeout: 60_000 });
  if (!dashboard(new URL(page.url()))) throw new Error("Dashboard changed");
  pilotEvent("DASHBOARD_READY");
}

export async function manualLogin({ vault = false } = {}) {
  const connection = vault ? await readVaultConnection() : null;
  const browser = await openBrowser();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    console.info(vault
      ? "Вход через Vault. Если VFS запросит проверку, пройдите её в этом окне и завершите вход."
      : "Войдите в открытом окне и самостоятельно пройдите проверку сайта.");
    await loginToDashboard(page, connection);
    await saveSession(context);
    await rm(loginRequiredFile,{force:true});
    console.info("Сессия сохранена в личной папке VFS (auth.json).");
  } finally {
    await browser.close();
  }
}

if (isMain(import.meta.url)) {
  const action = process.argv.includes("--check-db")
    ? readVaultConnection().then(readVaultLogin).then(() => console.info("Подключение к базе и оба секрета VFS проверены."))
    : import("./open_edge_login.mjs").then(({openEdgeLogin}) => openEdgeLogin());
  action.catch(error => {
    logFailure(process.argv.includes("--check-db") ? "Проверка подключения к базе не завершена."
      : "Вход не завершён. Проверьте открытое окно и состояние подключения.", error);
    process.exitCode = 1;
  });
}
