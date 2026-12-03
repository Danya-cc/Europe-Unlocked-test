import { captureAnnouncement } from "./visametric.mjs";

export async function recognizeAnnouncement(key, read = fetch) {
  if (!key?.trim()) throw new Error("OCR_KEY_MISSING");
  const notice = await captureAnnouncement(read);
  const form = new FormData();
  form.set("file", notice, "visametric-notice.png");
  form.set("language", "rus");
  form.set("OCREngine", "2");
  form.set("scale", "true");
  form.set("isOverlayRequired", "false");
  const response = await read("https://api.ocr.space/parse/image", {
    method: "POST", headers: {apikey: key.trim()}, body: form,
    redirect: "error", signal: AbortSignal.timeout(35000),
  });
  if (!response.ok) throw new Error("OCR_HTTP_" + response.status);
  const data = await response.json();
  const page = data.ParsedResults?.[0];
  if (data.IsErroredOnProcessing || Number(data.OCRExitCode) !== 1 ||
      Number(page?.FileParseExitCode) !== 1 || !page.ParsedText?.trim()) throw new Error("OCR_NO_TEXT");
  return page.ParsedText.replace(/\r\n/g, "\n").trim();
}

export async function sendAnnouncement(key, chatId, photoId, token, telegram, recognize = recognizeAnnouncement) {
  let body, status;
  try {
    body = "Текст объявления · OCR.Space\n\n" + await recognize(key);
    status = "sent";
  } catch (error) {
    status = /^(?:OCR|RENDER)_[A-Z0-9_]+$/.test(error?.message) ? error.message : "OCR_UNAVAILABLE";
    console.warn("VisaMetric announcement:", status);
    body = "Не удалось получить текст объявления от OCR.Space. Новый запрос — /germany.";
  }
  try {
    const reply = {message_id: photoId, allow_sending_without_reply: true};
    let receipt;
    if (body.length <= 4096) {
      receipt = await telegram(token, "sendMessage", {chat_id: chatId, text: body,
        reply_parameters: reply, link_preview_options: {is_disabled: true}});
    } else {
      const form = new FormData();
      form.set("chat_id", String(chatId));
      form.set("reply_parameters", JSON.stringify(reply));
      form.set("document", new Blob([body], {type:"text/plain;charset=utf-8"}), "visametric-ocr.txt");
      receipt = await telegram(token, "sendDocument", form);
    }
    if (receipt?.chat?.type !== "private" || String(receipt.chat.id) !== String(chatId) ||
        !Number.isSafeInteger(receipt.message_id)) return {status:"delivery_unconfirmed"};
    return {status, messageId: receipt.message_id};
  } catch {
    return {status:"delivery_unconfirmed"};
  }
}
