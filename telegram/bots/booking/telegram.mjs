async function sendToOwner({botToken, owner, fetchImpl = fetch}, recipient, method, form) {
  if (String(recipient) !== owner) throw Object.assign(new Error("Получатель недоступен."), { definitelyNotSent: true });
  form.set("chat_id", owner);
  const response = await fetchImpl("https://api.telegram.org/bot" + botToken + "/" + method, {
    method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(30000)
  });
  const data = await response.json().catch(() => null);
  if (response.status >= 400 && response.status < 500 && data?.ok === false && data.error_code === response.status) {
    throw Object.assign(new Error("Telegram отклонил отправку."), { definitelyNotSent: true });
  }
  const message = data?.result;
  if (!response.ok || data?.ok !== true || message?.chat?.type !== "private" ||
      String(message.chat.id) !== owner || !Number.isSafeInteger(message.message_id)) {
    throw new Error("Telegram не подтвердил доставку.");
  }
  return message;
}

export function telegramDelivery(config) {
  return async (recipient, bytes) => {
    const form = new FormData();
    form.set("document", new Blob([bytes], { type: "application/pdf" }), "VFS-confirmation.pdf");
    const message = await sendToOwner(config, recipient, "sendDocument", form);
    if (!message.document?.file_id) throw new Error("Telegram не подтвердил доставку документа.");
  };
}

export function telegramReviewNotice(config, recipient, text) {
  const form = new FormData();
  form.set("text", text);
  return sendToOwner(config, recipient, "sendMessage", form);
}

export async function telegramReviewPhoto(config, recipient, bytes) {
  if (!/^[1-9]\d*$/.test(config.owner || "")) throw new Error("Нужен личный чат владельца.");
  const form = new FormData();
  form.set("photo", new Blob([bytes], { type: "image/png" }), "ready.png");
  form.set("caption", "Форма заполнена. Проверьте и нажмите кнопку");
  form.set("protect_content", "true");
  const message = await sendToOwner(config, recipient, "sendPhoto", form);
  if (!message.photo?.some(size => size.file_id)) throw new Error("Telegram не подтвердил доставку снимка.");
}
