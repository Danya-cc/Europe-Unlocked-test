import pngjs from "pngjs";
import { Buffer } from "node:buffer";

export const visaMetricPage = "https://ru-appointment.visametric.com/ru";
const formBlock = ".intro_bg > .container:has(#mailConfirmCodeControl)";
const noticeList = ".intro_bg .karsilama-metin ul";
const announcement = noticeList + ":not(:has(img,input,button,canvas,svg))";
const viewportWidth = 900;
const maxSize = 5 * 1024 * 1024;

export async function captureVisaMetric(read = fetch) {
  const frame = await captureFrame(read, formBlock, ".intro_bg #mailConfirmCodeControl",
    (w, h) => w >= 600 && w < viewportWidth && h >= 300 && h <= 2500,
    ".intro_bg .imageCaptcha { visibility: hidden !important; }");
  const {width, height, data} = pngjs.PNG.sync.read(Buffer.from(await frame.arrayBuffer()));
  const firstRow = Math.round(height * 0.6);
  const bottom = {width, height: height - firstRow, data: data.subarray(firstRow * width * 4)};
  return new Blob([pngjs.PNG.sync.write(bottom, {deflateLevel: 4})], {type: "image/png"});
}

export async function captureAnnouncement(read = fetch) {
  // Accept only the narrow, text-only list. A viewport or full form fallback must never reach OCR.
  const capture = () => captureFrame(read, announcement, noticeList,
    (w, h) => w >= 300 && w <= 550 && h >= 50 && h <= 1600);
  try {
    return await capture();
  } catch (error) {
    if (!/^RENDER_HTTP_(502|503|504)$/.test(error?.message)) throw error;
    return capture();
  }
}

async function captureFrame(read, element, waitForSelector, validFrame, styles) {
  const api = new URL("https://api.microlink.io/");
  api.search = new URLSearchParams({
    url: visaMetricPage,
    "screenshot.element": element,
    "screenshot.type": "png",
    "viewport.width": String(viewportWidth),
    "viewport.height": "950",
    "viewport.deviceScaleFactor": "1",
    waitForSelector,
    force: "true",
    meta: "false",
  }).toString();
  if (styles) api.searchParams.set("styles", styles);
  const response = await read(api, {signal: AbortSignal.timeout(45000)});
  if (!response.ok) throw new Error("RENDER_HTTP_" + response.status);
  const result = await response.json();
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
  if (!image.ok || !image.headers.get("content-type")?.startsWith("image/png") ||
      Number(image.headers.get("content-length")) > maxSize) throw new Error("RENDER_INVALID_IMAGE");
  const bytes = await image.arrayBuffer();
  if (bytes.byteLength < 45 || bytes.byteLength > maxSize) throw new Error("RENDER_INVALID_IMAGE");
  // The service reports viewport dimensions in JSON. Read the actual cropped PNG's IHDR.
  const header = new DataView(bytes);
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 ||
      header.getUint32(bytes.byteLength - 8) !== 0x49454e44 || !validFrame(width, height)) {
    throw new Error("RENDER_UNEXPECTED_FRAME");
  }
  return new Blob([bytes], {type: "image/png"});
}
