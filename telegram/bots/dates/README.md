# Europe Unlocked | Свободные даты

Бот [@Europe_Unlocked_Dates_bot](https://t.me/Europe_Unlocked_Dates_bot) подключён к [теме «Свободные даты на визу»](https://t.me/c/5899788768/6/14) в группе Europe Unlocked. Тестовая отправка в тему подтверждена. Московский мониторинг сохраняет черновики в закрытой таблице Supabase. Публикация в Telegram отключена.

Каждые пять минут задание `dates-moscow-source-previews` вызывает `POST /dates-bot/sources/collect` с одноразовым ключом. Сборщик читает открытые московские ленты [Франции](https://www.leafvisa.io/razdachi-slotov/franciya/moskva) и [Италии](https://www.leafvisa.io/razdachi-slotov/italiya/moskva), затем открывает активные карточки VFS Global, VMS на Толмачёвском и Almaviva. Короткие раздачи могут пройти между проверками. Для Германии требуется подтвердить доступ к календарю VisaMetric.

В `posting.dates_source_previews` хранится последний результат по каждому оператору. В `drafts` лежат ссылка на наблюдение, категория, время источника, даты, часы и готовый текст с кнопкой официальной записи. Для черновика отметка доступности даты и время последнего наблюдения должны быть свежими (до 20 минут). Повторная проверка обновляет ту же строку. Статус `no_live_cards` означает, что в прочитанной ленте нет подходящей активной карточки. `stale` означает устаревшее наблюдение, `error` — ошибку проверки, `unverified` — отсутствие подтверждённого подключения.

Для просмотра черновиков в SQL Editor проекта:

```sql
select provider, checked_at, status, drafts, detail
from posting.dates_source_previews
order by provider;
```

Для включения расписания на новом развёртывании подставьте URL своего проекта после применения миграции и загрузки функции:

```sql
select cron.schedule('dates-moscow-source-previews', '*/5 * * * *',
  $$select posting.request_dates_preview('https://YOUR_PROJECT_REF.supabase.co')$$);
```

| Где искать | Что там находится |
| --- | --- |
| [Функция бота в Supabase](../../../supabase/functions/dates-bot/index.ts) | Подключение к Telegram и обработка запросов |
| [Шаблоны карточек](../../../supabase/functions/dates-bot/cards.mjs) | Группировка по стране, городу и типу записи, местное время приёма и кнопка записи |
| [Обработка проверок](../../../supabase/functions/dates-bot/checks.mjs) | Предпросмотр, сравнение с предыдущей проверкой и сохранение новых карточек |
| [Каталог стран и городов](../../../supabase/migrations/20261130152313_dates_catalog_and_cards.sql) | Франция, Германия и Италия, восемь городов подачи и статус каждой пары |
| [Тесты карточек](tests/cards.test.mjs) | Примеры для одного и нескольких городов |
