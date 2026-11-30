const maxBytes = 8 * 1024 * 1024;
const limit = "Пришли голосовое до 2 минут и до 8 МБ. Длинную запись можно разделить на несколько сообщений.";

export async function recognize(blob, key) {
  const form = new FormData();
  form.append("file", blob, blob.type.includes("wav") ? "speech.wav" : "voice.ogg");
  const result = await fetch("https://api.deepseek.com/v1/tools/asr", {
    method: "POST", headers: {Authorization: "Bearer " + key}, body: form, signal: AbortSignal.timeout(30000),
  });
  if (!result.ok) throw new Error("ASR_" + result.status);
  const answer = await result.json();
  return typeof answer.text === "string" ? answer.text.trim() : "";
}

export async function voiceInput(voice, config, telegram) {
  if (voice.duration > 120 || voice.file_size > maxBytes) return {error: limit};
  try {
    const file = await telegram(config.token, "getFile", {file_id: voice.file_id});
    if (file.file_size > maxBytes) return {error: limit};
    if (!/^[\w/-]+\.[\w]+$/.test(file.file_path ?? "")) throw new Error("FILE");
    const download = await fetch("https://api.telegram.org/file/bot" + config.token + "/" + file.file_path,
      {redirect: "error", signal: AbortSignal.timeout(15000)});
    if (!download.ok) throw new Error("DOWNLOAD");
    const blob = await download.blob();
    if (blob.size > maxBytes) return {error: limit};
    const text = await recognize(blob, config.deepseek);
    return text ? {text} : {error: "Не удалось разобрать слова. Запиши ещё раз или пришли текст."};
  } catch (e) {
    if (e.message === "ASR_402") return {error: "На балансе DeepSeek недостаточно средств для распознавания."};
    return {error: "Не удалось распознать голосовое. Попробуй ещё раз или пришли текст."};
  }
}
