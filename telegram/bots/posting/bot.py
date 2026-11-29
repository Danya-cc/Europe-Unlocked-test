"""Single-owner Telegram editor. Run one polling process per bot."""
import os
import re
import sys
import time

import psycopg

from api import APIError, Telegram, generate, load_env
from editor import messages_for, sync_documents


INTRO = ("Пришли тему, вопрос читателя или заметки. Я покажу черновик здесь. "
         "Правки можно присылать обычным сообщением.\n\n"
         "/new начинает новый пост. /draft показывает последнюю версию.")


class EditorBot:
    def __init__(self, db, telegram, owner, channel, writer=generate):
        self.db = db
        self.tg = telegram
        self.owner = owner
        self.channel = channel
        self.writer = writer

    def active(self):
        return self.db.execute(
            "select id from posting.drafts where owner_id=%s and status='editing'",
            (self.owner,)).fetchone()

    def handle_text(self, text):
        db = self.db
        active = self.active()
        if text.startswith("/"):
            command = text.split()[0].split("@")[0]
            if command == "/new":
                if active:
                    db.execute("update posting.drafts set status='archived' where id=%s", active)
                self.tg.send(self.owner, "Пришли тему нового поста.")
            elif command == "/draft":
                last = None if not active else db.execute(
                    "select id, kind, body from posting.versions where draft_id=%s order by id desc limit 1",
                    active).fetchone()
                if last:
                    version, kind, body = last
                    self.tg.send(self.owner, body, version if kind == "draft" else None)
                else:
                    self.tg.send(self.owner, "Открытого черновика пока нет. Пришли тему.")
            else:
                self.tg.send(self.owner, INTRO)
            return
        if not active:
            active = db.execute(
                "insert into posting.drafts (owner_id, channel_id) values (%s,%s) returning id",
                (self.owner, self.channel)).fetchone()
        try:
            kind, body = self.writer(messages_for(db, active[0], text))
        except (APIError, ValueError) as exc:
            print(type(exc).__name__, str(exc), flush=True)
            self.tg.send(self.owner, "Не удалось подготовить ответ. Проверь настройки редактора и пришли сообщение ещё раз.")
            return
        version, = db.execute(
            """insert into posting.versions (draft_id, instruction, kind, body)
               values (%s,%s,%s,%s) returning id""", (active[0], text, kind, body)).fetchone()
        self.tg.send(self.owner, body, version if kind == "draft" else None)

    def publish(self, version):
        db = self.db
        with db.transaction():
            row = db.execute(
                """select d.id, v.body from posting.drafts d join posting.versions v on v.draft_id=d.id
                   where d.owner_id=%s and d.channel_id=%s and d.status='editing' and v.id=%s
                   and v.kind='draft' and v.id=(select max(id) from posting.versions where draft_id=d.id)
                   for update of d""", (self.owner, self.channel, version)).fetchone()
            if not row:
                return "Эта кнопка уже неактивна. Текущий текст можно открыть командой /draft."
            draft_id, body = row
            db.execute("update posting.drafts set status='sending' where id=%s", (draft_id,))
            db.execute("""insert into posting.publications (draft_id, version_id, approved_by)
                          values (%s,%s,%s)""", (draft_id, version, self.owner))
        # Claim is durable before sending. A timeout after Telegram accepted the post must never resubmit it.
        try:
            sent = self.tg.send(self.channel, body)
        except APIError as exc:
            if 400 <= exc.status < 500:
                with db.transaction():
                    db.execute("delete from posting.publications where draft_id=%s", (draft_id,))
                    db.execute("update posting.drafts set status='editing' where id=%s", (draft_id,))
                return "Telegram отклонил публикацию. Проверь канал и права бота, затем открой /draft."
            db.execute("update posting.drafts set status='uncertain' where id=%s", (draft_id,))
            return "Telegram не подтвердил отправку. Проверь канал вручную. Автоматического повтора не будет."
        with db.transaction():
            db.execute("update posting.publications set telegram_message_id=%s where draft_id=%s",
                       (sent["message_id"], draft_id))
            db.execute("update posting.drafts set status='published' where id=%s", (draft_id,))
        return "Пост опубликован."

    def handle(self, update, checkpoint):
        callback = update.get("callback_query")
        msg = (callback or {}).get("message") or update.get("message") or {}
        sender = (callback or msg).get("from", {}).get("id")
        chat = msg.get("chat", {})
        if sender != self.owner or chat.get("type") != "private" or chat.get("id") != self.owner:
            checkpoint()
            return
        if callback:
            try:
                self.tg.call("answerCallbackQuery", callback_query_id=callback["id"])
            except APIError:
                pass  # Expired UI feedback does not determine the database state.
            match = re.fullmatch(r"publish:([1-9]\d{0,17})", callback.get("data", ""))
            if match:
                result = self.publish(int(match.group(1)))
                self.tg.send(self.owner, result)
            checkpoint()
        else:
            with self.db.transaction():
                if msg.get("text", "").strip():
                    self.handle_text(msg["text"].strip())
                else:
                    self.tg.send(self.owner, "Пришли тему или правки текстом.")
                checkpoint()


def run(db):
    tg = Telegram(os.environ["TELEGRAM_BOT_TOKEN"])
    bot_id = tg.call("getMe")["id"]
    owner, channel = int(os.environ["TELEGRAM_OWNER_ID"]), int(os.environ["TELEGRAM_CHANNEL_ID"])
    if owner <= 0 or channel >= 0:
        raise ValueError("Проверь числовые ID владельца и канала.")
    if not db.execute("select pg_try_advisory_lock(%s)", (bot_id,)).fetchone()[0]:
        raise ValueError("Этот бот уже запущен.")
    if tg.call("getWebhookInfo")["url"]:
        raise ValueError("У бота уже настроен webhook. Сначала согласуйте переход на получение обновлений через опрос.")
    bot = EditorBot(db, tg, owner, channel)
    # Pending requests after an interrupted process may already have reached Telegram.
    pending = db.execute("""update posting.drafts set status='uncertain' where status='sending'
                            and owner_id=%s and channel_id=%s returning id""", (owner, channel)).fetchall()
    if pending:
        tg.send(owner, "Отправка была прервана. Проверь последние посты в канале перед новой публикацией.")
    while True:
        row = db.execute("""select next_update from posting.poll_offsets where bot_id=%s
                            and updated_at > now() - interval '6 days'""", (bot_id,)).fetchone()
        try:
            updates = tg.call("getUpdates", offset=row[0] if row else 0, timeout=25,
                              allowed_updates=["message", "callback_query"])
            for update in updates:
                def checkpoint():
                    db.execute("""insert into posting.poll_offsets (bot_id, next_update) values (%s,%s)
                                  on conflict (bot_id) do update set next_update=excluded.next_update,
                                  updated_at=now()""", (bot_id, update["update_id"] + 1))
                bot.handle(update, checkpoint)
        except APIError as exc:
            print(str(exc), flush=True)
            time.sleep(5)


def main():
    load_env()
    mode = sys.argv[1:] or ["run"]
    if mode not in (["run"], ["sync-docs"]):
        raise ValueError("Используйте bot.py run или bot.py sync-docs.")
    required = ["DATABASE_URL"]
    if mode == ["run"]:
        required += ["TELEGRAM_BOT_TOKEN", "DEEPSEEK_API_KEY", "TELEGRAM_OWNER_ID", "TELEGRAM_CHANNEL_ID"]
    missing = [key for key in required if not os.getenv(key)]
    if missing:
        raise ValueError("Заполни настройки: " + ", ".join(missing))
    with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True, connect_timeout=12) as db:
        if mode == ["sync-docs"]:
            sync_documents(db)
            print("Оба редакционных документа синхронизированы.")
        else:
            run(db)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, APIError) as error:
        sys.exit(str(error))
    except psycopg.Error as error:
        sys.exit(f"Ошибка PostgreSQL ({error.sqlstate or type(error).__name__}). Проверь DATABASE_URL и миграцию.")
