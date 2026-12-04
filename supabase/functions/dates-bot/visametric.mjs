import pngjs from "pngjs";
import { Buffer } from "node:buffer";

export const visaMetricPage = "https://ru-appointment.visametric.com/ru";
const readySelector = ".intro_bg #mailConfirmCodeControl";
const viewport = {width: 900, height: 950, deviceScaleFactor: 1};
const maxSize = 5 * 1024 * 1024;
const maxPixels = 5_000_000;
// The second name is the existing secret in the deployed Supabase project.
const backupToken = () => globalThis.Deno?.env.get("BROWSERLESS_API_TOKEN")?.trim() ||
  globalThis.Deno?.env.get("BROWSERIESS_API_KEY")?.trim();

export async function captureVisaMetric(read = fetch, token = backupToken(), backupOnly = false) {
  if (backupOnly) return captureBackup(read, token);
  try {
    return await captureMicrolink(read);
  } catch (error) {
    const transient = /^(RENDER_HTTP_(408|429|5\d\d)|RENDER_INVALID_(RESULT|IMAGE)|RENDER_UNEXPECTED_FRAME)$/.test(error?.message) ||
      error instanceof TypeError || error instanceof SyntaxError || ["AbortError", "TimeoutError"].includes(error?.name);
    if (!token || !transient) throw error;
  }
  return captureBackup(read, token);
}

async function captureBackup(read, token) {
  if (!token) throw new Error("BROWSERLESS_KEY_MISSING");
  const url = new URL("https://production-sfo.browserless.io/screenshot");
  url.searchParams.set("token", token);
  const body = {
    url: visaMetricPage, viewport, options: {type: "png", fullPage: true},
    gotoOptions: {waitUntil: "networkidle2", timeout: 20000},
    waitForSelector: {selector: readySelector, timeout: 8000},
  };
  let response;
  try {
    response = await read(url, {method: "POST", headers: {"Content-Type": "application/json", "Cache-Control": "no-cache"},
      redirect: "error", signal: AbortSignal.timeout(35000), body: JSON.stringify(body)});
  } catch {
    // A fetch error may include the URL with its credential.
    throw new Error("BROWSERLESS_UNAVAILABLE");
  }
  if (!response.ok) throw new Error("BROWSERLESS_HTTP_" + response.status);
  return croppedPng(response);
}

async function captureMicrolink(read) {
  const api = new URL("https://api.microlink.io/");
  api.search = new URLSearchParams({
    url: visaMetricPage,
    "screenshot.fullPage": "true",
    "screenshot.type": "png",
    "viewport.width": String(viewport.width),
    "viewport.height": String(viewport.height),
    "viewport.deviceScaleFactor": String(viewport.deviceScaleFactor),
    waitForSelector: readySelector,
    force: "true",
    meta: "false",
  }).toString();
  const response = await read(api, {signal: AbortSignal.timeout(45000)});
  if (!response.ok) throw new Error("RENDER_HTTP_" + response.status);
  const result = await response.json();
  if (Number(result.statusCode) >= 400) throw new Error("SOURCE_HTTP_" + result.statusCode);
  const shot = result.data?.screenshot;
  if (result.status !== "success" || result.data?.url !== visaMetricPage ||
      shot?.type !== "png" || !(shot.size > 0 && shot.size <= maxSize)) {
    throw new Error("RENDER_INVALID_RESULT");
  }
  const imageUrl = new URL(shot.url);
  if (imageUrl.protocol !== "https:" || imageUrl.username || imageUrl.password || imageUrl.port ||
      !(imageUrl.hostname.endsWith(".microlink.io") || imageUrl.hostname === "microlink-cdn.s3.amazonaws.com")) {
    throw new Error("RENDER_INVALID_URL");
  }
  const image = await read(imageUrl, {redirect: "error", signal: AbortSignal.timeout(15000)});
  return croppedPng(image);
}

async function croppedPng(image) {
  if (!image.ok || !image.headers.get("content-type")?.startsWith("image/png") ||
      Number(image.headers.get("content-length")) > maxSize) throw new Error("RENDER_INVALID_IMAGE");
  const bytes = await image.arrayBuffer();
  if (bytes.byteLength < 45 || bytes.byteLength > maxSize) throw new Error("RENDER_INVALID_IMAGE");
  // Renderer metadata can describe the viewport. The PNG header describes the whole page.
  const header = new DataView(bytes);
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 ||
      header.getUint32(bytes.byteLength - 8) !== 0x49454e44 ||
      width < 600 || height < 300 || width * height > maxPixels) {
    throw new Error("RENDER_UNEXPECTED_FRAME");
  }

  let frame;
  try {
    frame = pngjs.PNG.sync.read(Buffer.from(bytes));
  } catch {
    throw new Error("RENDER_INVALID_IMAGE");
  }
  const cropHeight = Math.round(height * 0.4);
  const offset = (height - cropHeight) * width * 4;
  const trimRows = Math.round(cropHeight * 0.75);
  const bottom = {
    width, height: cropHeight - trimRows,
    data: frame.data.subarray(offset, (height - trimRows) * width * 4),
  };
  return new Blob([pngjs.PNG.sync.write(bottom)], {type: "image/png"});
}
