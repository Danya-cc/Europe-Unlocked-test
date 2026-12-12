import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const isMain = url => Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === url;

export async function openBrowser({ headless = false } = {}) {
  const { chromium } = await import("playwright");
  const channel = process.env.VFS_BROWSER_CHANNEL || (process.platform === "win32" ? "msedge" : undefined);
  return chromium.launch({ headless, channel });
}

// Playwright and database error messages can contain form values or query parameters.
export function logFailure(stage, error) {
  const code = String(error?.code ?? error?.name ?? "");
  console.error("[%s] %s (%s)", new Date().toISOString(), stage, /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : "error");
}
