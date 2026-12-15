import { resolve } from "node:path";
import { appendFileSync, existsSync, renameSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const isMain = url => Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === url;

export async function openBrowser({ headless = false } = {}) {
  const { chromium } = await import("playwright");
  const channel = process.env.VFS_BROWSER_CHANNEL || (process.platform === "win32" ? "msedge" : undefined);
  return chromium.launch({ headless, channel });
}

// Only fixed stage names and known codes can enter the local pilot journal.
export function pilotErrorCode(error) {
  const code = String(error?.code ?? "");
  if (/^(?:[0-9A-Z]{5}|E(?:CONNRESET|CONNREFUSED|TIMEDOUT|NOENT)|(?:LOCK|CONNECTION|VFS|OWNER|SLOT|BOOKING|REVIEW)_[A-Z_]{1,40})$/.test(code)) return code;
  if (error?.name === "TimeoutError") return "TIMEOUT";
  if (error?.name === "AbortError") return "ABORTED";
  if (/target .* closed|browser has been closed|page closed/i.test(error?.message)) return "BROWSER_CLOSED";
  return "ERROR";
}

export function pilotEvent(stage, error) {
  if (!process.argv.includes("--pilot") || !process.env.LOCALAPPDATA || !/^[A-Z_]+$/.test(stage)) return;
  const file = resolve(process.env.LOCALAPPDATA, ".europe-unlocked-test", "vfs", "pilot.log");
  try {
    if (existsSync(file) && statSync(file).size > 256 * 1024) renameSync(file, file + ".1");
    appendFileSync(file, new Date().toISOString() + " " + stage + (error ? " " + pilotErrorCode(error) : "") + "\n", {mode:0o600});
  } catch {
    console.error("Не удалось записать журнал пилота.");
  }
}

// Playwright and database error messages can contain form values or query parameters.
export function logFailure(stage, error) {
  pilotEvent("FAILURE", error);
  const code = String(error?.code ?? error?.name ?? "");
  console.error("[%s] %s (%s)", new Date().toISOString(), stage, /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : "error");
}
