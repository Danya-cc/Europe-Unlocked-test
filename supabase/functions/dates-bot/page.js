import pngjs from "pngjs";
import { Buffer } from "node:buffer";

export const visaMetricPage = Deno.env.get("PAGE_URL")?.trim();
const readySelector = ".intro_bg #mailConfirmCodeControl";
const viewport = {width: 900, height: 950, deviceScaleFactor: 1};
const maxSize = 5 * 1024 * 1024;
const maxPixels = 5_000_000;

const backupToken = () => globalThis.Deno?.env.get("BROWSERLESS_API_TOKEN")?.trim() ||
  globalThis.Deno?.env.get("BROWSERIESS_API_KEY")?.trim();

// Добавлен параметр userData
export async function captureVisaMetric(read = fetch, token = backupToken(), backupOnly = false, userData = null) {
  if (backupOnly) return captureBackup(read, token, userData);
  try {
    return await captureMicrolink(read, userData);
  } catch (error) {
    const transient = /^(RENDER_HTTP_(408|429|5\d\d)|RENDER_INVALID_(RESULT|IMAGE)|RENDER_UNEXPECTED_FRAME)$/.test(error?.message) ||
      error instanceof TypeError || error instanceof SyntaxError || ["AbortError", "TimeoutError"].includes(error?.name);
    if (!token || !transient) throw error;
  }
  return captureBackup(read, token, userData);
}

async function captureBackup(read, token, userData) {
  if (!token) throw new Error("BROWSERLESS_KEY_MISSING");
  
  // Используем эндпоинт /function для выполнения кастомного скрипта Puppeteer
  const url = new URL("https://production-sfo.browserless.io/function");
  url.searchParams.set("token", token);
  
  // Безопасно экранируем данные пользователя для вставки в JS-код
  const safeUserData = userData ? JSON.stringify(userData) : "null";

  // Формируем JS-код для Puppeteer
  const code = `
    export default async function ({ page }) {
      await page.goto("${visaMetricPage}", { waitUntil: "networkidle2", timeout: 20000 });
      await page.waitForSelector("${readySelector}", { timeout: 8000 });
      
      const userData = ${safeUserData};
      if (userData) {
        // Вводим код в поле
        await page.type("${readySelector}", userData);
        
        // Имитируем нажатие Enter для отправки формы
        await page.keyboard.press("Enter");
        
        // ВАЖНО: Если Enter не отправляет форму, раскомментируйте строку ниже и укажите селектор кнопки
        // await page.click('СЕЛЕКТОР_КНОПКИ_ОТПРАВИТЬ');
        
        // Ждем 3 секунды, чтобы страница успела загрузить результат после ввода кода
        await new Promise(r => setTimeout(r, 3000));
      }
      
      // Возвращаем скриншот в формате base64 (так безопаснее для API)
      return { data: await page.screenshot({ fullPage: true, type: "png", encoding: "base64" }) };
    }
  `;

  const body = { code };
  
  let response;
  try {
    response = await read(url, {
      method: "POST", 
      headers: {"Content-Type": "application/json", "Cache-Control": "no-cache"},
      redirect: "error", 
      signal: AbortSignal.timeout(35000), // Даем чуть больше времени из-за ожидания ввода
      body: JSON.stringify(body)
    });
  } catch {
    throw new Error("BROWSERLESS_UNAVAILABLE");
  }
  
  if (!response.ok) throw new Error("BROWSERLESS_HTTP_" + response.status);
  
  // Разбираем base64 ответ от Browserless
  const result = await response.json();
  if (!result || !result.data) throw new Error("RENDER_INVALID_RESULT");
  
  const buffer = Buffer.from(result.data, 'base64');
  
  // Создаем искусственный Response, чтобы передать его в функцию обрезки croppedPng
  const imageResponse = new Response(buffer, { 
    headers: { 
      "content-type": "image/png", 
      "content-length": String(buffer.length) 
    } 
  });
  
  return croppedPng(imageResponse);
}

async function captureMicrolink(read, userData) {
  const api = new URL("https://api.microlink.io/");
  const params = new URLSearchParams({
    url: visaMetricPage,
    "screenshot.fullPage": "true",
    "screenshot.type": "png",
    "viewport.width": String(viewport.width),
    "viewport.height": String(viewport.height),
    "viewport.deviceScaleFactor": String(viewport.deviceScaleFactor),
    waitForSelector: readySelector,
    force: "true",
    meta: "false",
  });

  // Если есть данные, добавляем сценарий (actions) для Microlink
  if (userData) {
    params.append("action.type", "type");
    params.append("action.selector", readySelector);
    params.append("action.text", userData);
    
    // Имитируем нажатие Enter
    params.append("action.1.type", "press");
    params.append("action.1.key", "Enter");
    
    // Если нужна кнопка, замените действия выше на:
    // params.append("action.1.type", "click");
    // params.append("action.1.selector", "СЕЛЕКТОР_КНОПКИ");
    
    // Ждем загрузки после ввода
    params.append("action.2.type", "wait");
    params.append("action.2.timeout", "3000");
  }

  api.search = params.toString();
  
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