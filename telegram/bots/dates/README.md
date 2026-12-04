# Europe Unlocked | Свободные даты

Рабочий бот запущен в Supabase как Edge Function `dates-bot`. Telegram передаёт команды на её webhook. GitHub хранит исходный код и историю изменений. Для запроса снимка откройте личный чат с ботом и отправьте `/germany`.

Бот [@Europe_Unlocked_Dates_bot](https://t.me/Europe_Unlocked_Dates_bot) подключён к [теме «Свободные даты на визу»](https://t.me/c/5899788768/6/14) в группе Europe Unlocked. Тестовая отправка в тему подтверждена. Московский мониторинг сохраняет черновики в закрытой таблице Supabase. Публикацией новых дат управляет флаг `enabled` в таблице доставки соответствующего источника.

Каждые пять минут задание `dates-moscow-source-previews` вызывает `POST /dates-bot/sources/collect` с одноразовым ключом. Сборщик читает открытые московские ленты [Франции](https://www.leafvisa.io/razdachi-slotov/franciya/moskva) и [Италии](https://www.leafvisa.io/razdachi-slotov/italiya/moskva), затем открывает активные карточки VFS Global, VMS на Толмачёвском и Almaviva. Короткие раздачи могут пройти между проверками. Для Германии требуется подтвердить доступ к календарю VisaMetric.

В `posting.dates_source_previews` хранится последний результат по каждому оператору. В `drafts` лежат ссылка на наблюдение, категория, время источника, даты, часы и готовый текст с кнопкой официальной записи. Для черновика отметка доступности даты и время последнего наблюдения должны быть свежими (до 20 минут). Повторная проверка обновляет ту же строку. Статус `no_live_cards` означает, что в прочитанной ленте нет подходящей активной карточки. `stale` означает устаревшее наблюдение, `error` — ошибку проверки, `unverified` — отсутствие подтверждённого подключения.

Для просмотра черновиков в SQL Editor проекта:

```sql
select provider, checked_at, status, drafts, detail
from posting.dates_source_previews
order by provider;
```

## Личный скриншот VisaMetric

Для развёртывания из репозитория задайте в секретах Edge Functions адрес страницы в `PAGE_URL` и ключ OCR.Space в `OCR_SPACE_API_KEY`.

Основной сервис захвата — Microlink. Для резерва добавьте API-токен Browserless в секреты Edge Functions под именем `BROWSERLESS_API_TOKEN`. При исчерпании квоты Microlink, сетевом тайм-ауте или ошибке сервера бот однократно вызывает Browserless для того же фрагмента страницы. [API скриншотов Browserless](https://docs.browserless.io/rest-apis/screenshot-api)

Команда `/germany` в личном чате присылает текст, распознанный OCR.Space. Для распознавания бот берёт нижние 40% снимка страницы во всю ширину и срезает нижние 75% этого фрагмента. Команда доступна получателю из `posting.dates_screenshot_recipient`. [Открыть бота в Telegram](https://t.me/Europe_Unlocked_Dates_bot?start=germany)

При первом подключении после миграции и развёртывания функции администратор выполняет запрос в SQL Editor, подставив числовой ID получателя и URL проекта. Telegram разрешает боту начать отправку после того, как получатель хотя бы раз открыл с ним диалог и нажал «Старт».

```sql
with recipient as (
  insert into posting.dates_screenshot_recipient(chat_id,setup_ticket,setup_until)
  values (YOUR_TELEGRAM_USER_ID,gen_random_uuid(),now()+interval '2 minutes')
  on conflict (singleton) do update set setup_ticket=excluded.setup_ticket,setup_until=excluded.setup_until
  where posting.dates_screenshot_recipient.chat_id=excluded.chat_id
  returning setup_ticket
)
select net.http_post(
  url:='https://YOUR_PROJECT_REF.supabase.co/functions/v1/dates-bot/telegram/setup',
  headers:=jsonb_build_object('Content-Type','application/json','X-Dates-Ticket',setup_ticket),
  body:='{}'::jsonb, timeout_milliseconds:=100000
) from recipient;
```

При подключении бот регистрирует webhook и отправляет первый результат распознавания. В `last_result` бот сохраняет статус. При `sent` поля `last_photo_id` и `last_sent_at` содержат номер текстового сообщения Telegram и время отправки. При `start_required` получатель может открыть бота по ссылке выше.

## Расписание сбора черновиков

Для включения расписания на новом развёртывании подставьте URL своего проекта после применения миграции и загрузки функции.

```sql
select cron.schedule('dates-moscow-source-previews', '*/5 * * * *',
  $$select posting.request_dates_preview('https://YOUR_PROJECT_REF.supabase.co')$$);
```

| Где искать | Что там находится |
| --- | --- |
| [Функция бота в Supabase](../../../supabase/functions/dates-bot/index.ts) | Подключение к Telegram и обработка запросов |
| [Шаблоны карточек](../../../supabase/functions/dates-bot/cards.js) | Группировка по стране, городу и типу записи, местное время приёма и кнопка записи |
| [Обработка проверок](../../../supabase/functions/dates-bot/checks.js) | Предпросмотр, сравнение с предыдущей проверкой и сохранение новых карточек |
| [Каталог стран и городов](../../../supabase/migrations/20261130152313_dates_catalog_and_cards.sql) | Франция, Германия и Италия, восемь городов подачи и статус каждой пары |
| [Тесты карточек](tests/cards.test.mjs) | Примеры для одного и нескольких городов |
