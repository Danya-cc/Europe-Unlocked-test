window.STATE =
{
  "version": 2,
  "slug": "visa-booking",
  "dir": "2026-12-01-visa-booking--wip",
  "title": "Europe Unlocked — бот записи в визовый центр",
  "mode": "semi",
  "depth": "normal",
  "tier": "T2",
  "briefFile": "2026-12-01-brief.md",
  "memoryFile": "AGENTS.md",
  "memoryOwner": "autopilot",
  "skillDir": "C:/Users/after/.agents/skills/autopilot",
  "baseCommit": null,
  "startedAt": "2026-12-01T09:58:53+05:00",
  "updatedAt": "2026-12-01T10:14:28+05:00",
  "finishedAt": null,
  "stages": [
    {
      "id": "preflight",
      "status": "done",
      "startedAt": "2026-12-01T09:58:53+05:00",
      "finishedAt": "2026-12-01T09:59:02+05:00"
    },
    {
      "id": "manifest",
      "status": "done",
      "startedAt": "2026-12-01T09:59:02+05:00",
      "finishedAt": "2026-12-01T09:59:56+05:00"
    },
    {
      "id": "briefing",
      "status": "done",
      "startedAt": "2026-12-01T09:59:56+05:00",
      "finishedAt": "2026-12-01T10:11:06+05:00"
    },
    {
      "id": "spec",
      "status": "done",
      "startedAt": "2026-12-01T10:11:06+05:00",
      "finishedAt": "2026-12-01T10:13:36+05:00"
    },
    {
      "id": "plan",
      "status": "active",
      "startedAt": "2026-12-01T10:13:36+05:00"
    },
    {
      "id": "build",
      "status": "pending"
    },
    {
      "id": "review",
      "status": "pending"
    },
    {
      "id": "final",
      "status": "pending"
    }
  ],
  "requirements": {
    "total": 16,
    "done": 0,
    "inTicket": 16,
    "inSpec": 0,
    "placeholder": 0,
    "deferred": 0,
    "dropped": 0
  },
  "tickets": [
    {
      "id": "01",
      "title": "Хранение заявок и документов",
      "requirements": [
        "G03",
        "R12i",
        "R08"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "telegram/bots/booking/store.mjs"
      ],
      "review": "да — фундамент",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "02",
      "title": "Поиск и запись",
      "requirements": [
        "R03",
        "R04",
        "R05",
        "R06",
        "R07",
        "R10i",
        "R13i",
        "G01"
      ],
      "blockedBy": [
        "01"
      ],
      "wave": 2,
      "zone": [
        "telegram/bots/booking/service.mjs"
      ],
      "review": "нет",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "03",
      "title": "Telegram и личная форма",
      "requirements": [
        "R01",
        "R02",
        "R09",
        "R11i",
        "G02",
        "R12i",
        "R07",
        "R08"
      ],
      "blockedBy": [
        "01"
      ],
      "wave": 2,
      "zone": [
        "telegram/bots/booking/public/"
      ],
      "review": "да — вход",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    }
  ],
  "tests": null,
  "debt": {
    "placeholders": [],
    "assumptions": [],
    "emptyEnv": []
  },
  "additions": [],
  "coverage": {
    "found": 4,
    "fixed": 3,
    "deferred": 1,
    "items": [
      "Живые поиск, запись и PDF требуют проверенного доступа у VFS."
    ]
  },
  "concerns": [],
  "blind": null,
  "beats": [
    "2026-12-01T09:58:53+05:00",
    "2026-12-01T09:59:02+05:00",
    "2026-12-01T09:59:54+05:00",
    "2026-12-01T09:59:56+05:00",
    "2026-12-01T10:00:17+05:00",
    "2026-12-01T10:10:31+05:00",
    "2026-12-01T10:10:33+05:00",
    "2026-12-01T10:11:06+05:00",
    "2026-12-01T10:13:34+05:00",
    "2026-12-01T10:13:36+05:00",
    "2026-12-01T10:14:11+05:00",
    "2026-12-01T10:14:13+05:00",
    "2026-12-01T10:14:14+05:00",
    "2026-12-01T10:14:26+05:00",
    "2026-12-01T10:14:28+05:00"
  ],
  "rev": 16,
  "waiting": null,
  "waits": [
    {
      "kind": "briefing",
      "from": "2026-12-01T10:00:17+05:00",
      "to": "2026-12-01T10:10:31+05:00"
    },
    {
      "kind": "briefing",
      "from": "2026-12-01T10:10:33+05:00",
      "to": "2026-12-01T10:11:06+05:00"
    }
  ],
  "log": [
    {
      "t": "2026-12-01T09:58:53+05:00",
      "k": "init"
    },
    {
      "t": "2026-12-01T09:59:02+05:00",
      "k": "stage",
      "id": "manifest",
      "act": "start"
    },
    {
      "t": "2026-12-01T09:59:56+05:00",
      "k": "stage",
      "id": "briefing",
      "act": "start"
    },
    {
      "t": "2026-12-01T10:00:17+05:00",
      "k": "ask",
      "kind": "briefing",
      "note": "Первый маршрут, доступ агентства у оператора и место хранения реальных паспортных данных."
    },
    {
      "t": "2026-12-01T10:10:31+05:00",
      "k": "answered",
      "kind": "briefing"
    },
    {
      "t": "2026-12-01T10:10:33+05:00",
      "k": "ask",
      "kind": "briefing",
      "note": "Осталось название третьего города подачи во Францию."
    },
    {
      "t": "2026-12-01T10:11:06+05:00",
      "k": "answered",
      "kind": "briefing"
    },
    {
      "t": "2026-12-01T10:11:06+05:00",
      "k": "gate",
      "g": "G1",
      "ok": false,
      "open": 16,
      "total": 16
    },
    {
      "t": "2026-12-01T10:11:06+05:00",
      "k": "stage",
      "id": "spec",
      "act": "start"
    },
    {
      "t": "2026-12-01T10:13:34+05:00",
      "k": "gate",
      "g": "G2",
      "ok": true,
      "found": 4,
      "fixed": 3,
      "deferred": 1
    },
    {
      "t": "2026-12-01T10:13:36+05:00",
      "k": "stage",
      "id": "plan",
      "act": "start"
    },
    {
      "t": "2026-12-01T10:14:11+05:00",
      "k": "tier",
      "v": "T2"
    },
    {
      "t": "2026-12-01T10:14:13+05:00",
      "k": "tickets",
      "n": 3
    },
    {
      "t": "2026-12-01T10:14:14+05:00",
      "k": "gate",
      "g": "G3",
      "ok": false,
      "problems": 3
    },
    {
      "t": "2026-12-01T10:14:26+05:00",
      "k": "tickets",
      "n": 3
    },
    {
      "t": "2026-12-01T10:14:28+05:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    }
  ],
  "reqList": [
    {
      "id": "R01",
      "text": "«разрабатывать телеграм-бота»",
      "status": "in-ticket"
    },
    {
      "id": "R02",
      "text": "«он спрашивает данные пользователя»",
      "status": "in-ticket"
    },
    {
      "id": "R03",
      "text": "«на сайтах визовых центров находил свободные места»",
      "status": "in-ticket"
    },
    {
      "id": "R04",
      "text": "«в даты, которые указал пользователь»",
      "status": "in-ticket"
    },
    {
      "id": "R05",
      "text": "«И автоматически его туда записывает»",
      "status": "in-ticket"
    },
    {
      "id": "R06",
      "text": "«если удалось его записать»",
      "status": "in-ticket"
    },
    {
      "id": "R07",
      "text": "«PDF файл отправлять, с которым он придет в визовый центр»",
      "status": "in-ticket"
    },
    {
      "id": "R08",
      "text": "«проект Europe Unlocked, и мы будем делать этого большого бота там»",
      "status": "in-ticket"
    },
    {
      "id": "R09",
      "text": "«бота как leafvisa»",
      "status": "in-ticket"
    },
    {
      "id": "R10i",
      "text": "Условия совместной записи",
      "status": "in-ticket"
    },
    {
      "id": "R11i",
      "text": "Управление заявками",
      "status": "in-ticket"
    },
    {
      "id": "R12i",
      "text": "Изоляция персональных данных",
      "status": "in-ticket"
    },
    {
      "id": "R13i",
      "text": "Восстановление после сбоя",
      "status": "in-ticket"
    },
    {
      "id": "G01",
      "text": "«франция с другими городами москва, питер и еще один»",
      "status": "in-ticket"
    },
    {
      "id": "G02",
      "text": "«пока что в кабинет не заходили но можно сделать вход в лк»",
      "status": "in-ticket"
    },
    {
      "id": "G03",
      "text": "«в нашей бд»",
      "status": "in-ticket"
    }
  ],
  "gates": {
    "G1": {
      "ok": false,
      "at": "2026-12-01T10:11:06+05:00",
      "open": 16,
      "total": 16
    },
    "G2": {
      "ok": true,
      "at": "2026-12-01T10:13:34+05:00",
      "found": 4,
      "fixed": 3,
      "deferred": 1
    },
    "G3": {
      "ok": true,
      "at": "2026-12-01T10:14:28+05:00",
      "problems": 0
    }
  },
  "result": null
}
