> **Europe Unlocked test** · [Тестовая база](https://supabase.com/dashboard/project/glhdadrnivtjmtpyahem) · [Тестовый бот](https://t.me/Europe_Unlocked_test_bot)
>
> Включены рабочие анкеты в Telegram. Для подготовки записи владелец начинает с /vfs_pilot.
> Перед запуском прочитайте [настройки тестового проекта](TEST.md). Инструкции ниже описывают исходный проект.

# Europe Unlocked

Рабочий репозиторий Europe Unlocked. Основная ветка содержит код Telegram-ботов, функций Supabase и локального обработчика VFS Pilot.

- [Бот для постинга](telegram/bots/posting/README.md) — запуск, ключи и подтверждение публикаций.
- [Бот записи на визу во Францию](docs/booking/france-telegram-bot.md) — приём анкет, подготовка формы в VFS и мониторинг календаря.
- [VFS Pilot](telegram/bots/booking/applicant/README.md) — запуск и диагностика обработчика на компьютере.
- [Бот свободных дат](telegram/bots/dates/README.md) — уведомления о визовых слотах.
- [Личная запись на визу во Францию](telegram/bots/booking/README.md) — локальная версия для Киры, запуск и проверка. Реальная запись через VFS требует подключения оператора.
- [Стиль Киры](telegram/editorial/KIRA_STYLE_GUIDE.md) — инструкция редактору.
- [Аудит постов](telegram/editorial/KIRA_POST_AUDIT.md) — разбор архива по публикациям.
- [Структура базы](supabase/migrations/) — SQL для развёртывания таблиц в PostgreSQL.

Ссылки на сообщения старого канала внутри Markdown ведут в локальный экспорт Telegram, который хранится в исходной рабочей папке. В GitHub находятся сами редакционные документы.
