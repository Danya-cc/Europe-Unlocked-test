import json
import os
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


def load_env():
    path = Path(__file__).with_name(".env")
    if path.exists():
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            if line.strip() and not line.lstrip().startswith("#"):
                name, separator, value = line.partition("=")
                if not separator:
                    raise ValueError("В .env ожидаются строки ИМЯ=значение.")
                os.environ.setdefault(name.strip(), value.strip())


class APIError(Exception):
    def __init__(self, service, status=0):
        self.status = status
        super().__init__(f"{service}: {status or 'нет подтверждённого ответа'}")


def post(url, data, service, headers=None, timeout=50):
    request = Request(url, data=json.dumps(data).encode(), headers={
        "Content-Type": "application/json", **(headers or {})})
    try:
        with urlopen(request, timeout=timeout) as response:
            return json.load(response)
    except HTTPError as exc:
        raise APIError(service, exc.code) from None
    except (URLError, OSError, ValueError, EOFError) as exc:
        raise APIError(service) from None


class Telegram:
    def __init__(self, token):
        self.base = f"https://api.telegram.org/bot{token}/"

    def call(self, method, **params):
        reply = post(self.base + method, params, "Telegram")
        if not reply.get("ok"):
            raise APIError("Telegram", reply.get("error_code", 0))
        return reply["result"]

    def send(self, chat_id, body, version=None):
        params = {"chat_id": chat_id, "text": body, "link_preview_options": {"is_disabled": True}}
        if version is not None:
            params["reply_markup"] = {"inline_keyboard": [[
                {"text": "Опубликовать", "callback_data": f"publish:{version}"}]]}
        return self.call("sendMessage", **params)


def generate(messages):
    reply = post("https://api.deepseek.com/chat/completions", {
        "model": os.environ.get("DEEPSEEK_MODEL") or "deepseek-flash",
        "messages": messages, "response_format": {"type": "json_object"},
        "thinking": {"type": "disabled"}, "max_tokens": 3600,
    }, "DeepSeek", {"Authorization": "Bearer " + os.environ["DEEPSEEK_API_KEY"]}, timeout=120)
    try:
        answer = json.loads(reply["choices"][0]["message"]["content"])
        kind, body = answer["kind"], answer["text"].strip()
        if kind not in ("draft", "question") or not body or len(body.encode("utf-16-le")) > 8192:
            raise ValueError
    except (KeyError, IndexError, TypeError, ValueError, AttributeError):
        raise ValueError("DeepSeek вернул ответ неподходящего формата или длины.") from None
    return kind, body
