import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";

const columns = "id, owner_id, revision, status, private_data, document is not null as has_document, checked_at, created_at, updated_at";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const legacyOperatorAction = "Оператор запросил личное действие. Откройте официальный кабинет и проверьте состояние записи.";

function error(status, message) {
  return Object.assign(new Error(message), { status });
}

function requireRow(row) {
  if (!row) throw error(404, "Заявка не найдена.");
  return row;
}

function checkId(id) {
  if (!uuid.test(id)) throw error(404, "Заявка не найдена.");
}

export function createStore(sql, encryptionKey, { feedOperator, feedCategory } = {}) {
  const key = typeof encryptionKey === "string" ? Buffer.from(encryptionKey, "base64") : null;
  if (key?.length !== 32 || key.toString("base64") !== encryptionKey) {
    throw new Error("Ключ хранилища должен содержать 32 байта в формате base64.");
  }

  // A record's identity and the field name are authenticated with its contents.
  const aad = (owner, id, field) => Buffer.from(JSON.stringify([String(owner), id, field]));
  function seal(data, owner, id, field) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad(owner, id, field));
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  }
  function open(data, owner, id, field) {
    const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    decipher.setAAD(aad(owner, id, field));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
  }

  function privateBytes(data, owner, id) {
    return seal(Buffer.from(JSON.stringify(data)), owner, id, "application");
  }
  function record(row) {
    const data = JSON.parse(open(row.private_data, row.owner_id, row.id, "application").toString("utf8"));
    // Older records used needs_action for both an offer and this exact operator response.
    const status = row.status === "needs_action" && data.note === legacyOperatorAction ? "uncertain" : row.status;
    return {
      id: row.id, revision: row.revision, status, ...data, hasDocument: row.has_document,
      checkedAt: row.checked_at?.toISOString() ?? null, createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString()
    };
  }

  async function create(owner, criteria, requestKey) {
    if (!owner || typeof requestKey !== "string" || !requestKey.trim() || requestKey.length > 256) {
      throw error(400, "Нужны владелец и ключ запроса.");
    }
    const id = randomUUID();
    const data = privateBytes({ criteria, slot: null, reference: null, note: "" }, owner, id);
    return sql.begin(async tx => {
      const [inserted] = await tx`insert into booking_private.applications (id, owner_id, request_key, private_data)
        values (${id}, ${String(owner)}, ${requestKey}, ${data})
        on conflict (owner_id, request_key) do nothing returning ${tx.unsafe(columns)}`;
      if (inserted) return record(inserted);
      const [existing] = await tx`select ${tx.unsafe(columns)} from booking_private.applications
        where owner_id = ${String(owner)} and request_key = ${requestKey}`;
      return record(requireRow(existing));
    });
  }

  async function get(owner, id) {
    checkId(id);
    const [row] = await sql`select ${sql.unsafe(columns)} from booking_private.applications
      where owner_id = ${String(owner)} and id = ${id}`;
    return record(requireRow(row));
  }

  async function list(owner) {
    const rows = await sql`select ${sql.unsafe(columns)} from booking_private.applications
      where owner_id = ${String(owner)} order by created_at desc, id`;
    return rows.map(record);
  }

  // The row lock covers the revision check, decryption, and the update, across processes.
  async function mutate(owner, id, revision, from, to, change, previousCheck) {
    checkId(id);
    const expected = Array.isArray(from) ? from : [from];
    return sql.begin(async tx => {
      const [raw] = await tx`select ${tx.unsafe(columns)} from booking_private.applications
        where owner_id = ${String(owner)} and id = ${id} for update`;
      const current = record(requireRow(raw));
      const supersededCheck = previousCheck && (current.checkedAt !== previousCheck.checkedAt || current.note !== previousCheck.note);
      if (current.revision !== revision || !expected.includes(current.status) || supersededCheck) {
        throw error(409, "Заявка уже изменилась. Обновите карточку.");
      }
      const updates = await change(current, tx);
      // Polling can refresh the time and explanation while the owner is completing a form.
      const metadataOnly = current.status === to && ["searching", "needs_action"].includes(to)
        && Object.keys(updates).every(field => field === "checkedAt" || field === "note");
      const { criteria, slot, reference, note, checkedAt } = { ...current, ...updates };
      const encrypted = privateBytes({ criteria, slot, reference, note }, owner, raw.id);
      const documentUpdate = updates.bytes ? tx`, document = ${seal(updates.bytes, owner, raw.id, "document")}` : tx``;
      const [next] = await tx`update booking_private.applications
        set private_data = ${encrypted}, checked_at = ${checkedAt}, status = ${to},
            revision = revision + ${metadataOnly ? 0 : 1}, updated_at = clock_timestamp() ${documentUpdate}
        where owner_id = ${String(owner)} and id = ${id} returning ${tx.unsafe(columns)}`;
      return record(next);
    });
  }

  function editable(current) {
    if (current.hasDocument) throw error(409, "Подтверждение уже сохранено.");
  }

  function edit(owner, id, revision, criteria) {
    return mutate(owner, id, revision, ["searching", "needs_action"], "searching", current => {
      editable(current);
      return { criteria, reference: null, slot: null, note: "", checkedAt: null };
    });
  }

  function stop(owner, id, revision) {
    return mutate(owner, id, revision, ["searching", "needs_action"], "stopped", current => {
      editable(current);
      return { note: "" };
    });
  }

  function claim(owner, id, revision, slot, checkedAt, previousCheck, calendarSignal) {
    return mutate(owner, id, revision, "searching", "attempting", async (current, tx) => {
      editable(current);
      if (checkedAt != null) {
        const size = current.criteria.people ?? current.criteria.applicants.length;
        if (!Number.isSafeInteger(slot.places) || size < 1 || size > slot.places) {
          throw error(400, "В окне недостаточно подтверждённых мест для группы.");
        }
        const capacityError = () => Object.assign(error(409, "Места из этой проверки уже распределены."), {code:"SLOT_CAPACITY"});
        const requestId = current.criteria.intakeRequestId;
        if (requestId) {
          const [active] = calendarSignal ? await tx`select option_id,test_only from booking_intake.france_calendar_signals
            where id=${calendarSignal.signalId} and available and checked_at=${calendarSignal.checkedAt} for share`
            : await tx`select visa_option_id as option_id, profiles_test_only as test_only from booking_intake.requests
                where id=${requestId} and route='fr_vfs' and profiles_ready_at is not null for share`;
          if (!active) throw error(409, "Календарь уже изменился.");
          const closed = await tx`select 1 from booking_intake.france_calendar_signals
            where id is distinct from ${calendarSignal?.signalId ?? null}::bigint and test_only=${active.test_only} and option_id=${active.option_id}
              and city=${slot.city} and visit_date=${slot.date} and visit_time=${slot.time} and checked_at>=${checkedAt}
              and (not available or places<${size}) for share`;
          if (closed.length) throw error(409, "Источник уже отозвал это время для группы.");
          // A day hint and an exact-time signal can refer to the same visit. Share the hold across both.
          const visit = JSON.stringify([active.test_only,active.option_id,slot.city,slot.date,slot.time]);
          await tx`select pg_advisory_xact_lock(hashtextextended(${visit},7407))`;
          const [held] = await tx`select coalesce(sum(r.people),0)::integer as places from booking_intake.france_slot_holds h
            join booking_intake.requests r on r.id=h.request_id
            join booking_private.applications a on a.owner_id='fr-intake:' || r.id::text and a.request_key='fr_vfs'
            where h.city=${slot.city} and h.visit_date=${slot.date} and h.visit_time=${slot.time}
              and r.visa_option_id=${active.option_id} and r.profiles_test_only=${active.test_only}
              and (a.status in ('attempting','needs_action') or (a.status='uncertain' and a.document is null)
                or (a.document is not null and a.updated_at >= ${calendarSignal?.checkedAt ?? checkedAt}))`;
          if (held.places + size > slot.places) throw capacityError();
          await tx`insert into booking_intake.france_slot_holds (request_id,city,visit_date,visit_time)
            values (${requestId},${slot.city},${slot.date},${slot.time}) on conflict (request_id) do update
            set city=excluded.city,visit_date=excluded.visit_date,visit_time=excluded.visit_time`;
        }
        const reserved = await tx`insert into booking_private.slot_usage as usage
          (city, category, appointment_date, appointment_time, checked_at, capacity, used_places)
          values (${slot.city}, ${slot.category}, ${slot.date}, ${slot.time}, ${calendarSignal?.checkedAt ?? checkedAt}, ${slot.places}, ${size})
          on conflict (city, category, appointment_date, appointment_time, checked_at) do update
          set used_places = usage.used_places + excluded.used_places
          where usage.capacity = excluded.capacity
            and usage.used_places + excluded.used_places <= excluded.capacity
          returning used_places`;
        if (!reserved.length) throw capacityError();
      }
      return { slot, note: "", checkedAt: checkedAt ?? current.checkedAt };
    }, previousCheck);
  }

  async function transition(owner, id, revision, from, to, patch = {}, previousCheck) {
    const allowed = ["slot", "reference", "note", "checkedAt"];
    if (!patch || Object.keys(patch).some(field => !allowed.includes(field))) {
      throw error(400, "Некорректные поля перехода.");
    }
    return mutate(owner, id, revision, from, to, current => {
      if (!current.hasDocument && ["confirmed", "delivering", "delivered"].includes(to)) {
        throw error(409, "Сначала сохраните документ подтверждения.");
      }
      if (current.hasDocument && ["searching", "attempting", "stopped", "expired"].includes(to)) {
        throw error(409, "Запись уже подтверждена.");
      }
      if (current.hasDocument && (Object.hasOwn(patch, "slot") || Object.hasOwn(patch, "reference"))) {
        throw error(409, "Данные подтверждения уже сохранены.");
      }
      return patch;
    }, previousCheck);
  }

  async function saveDocument(owner, id, revision, { slot, reference, bytes }) {
    if (!(bytes instanceof Uint8Array) || !bytes.length || !slot || typeof reference !== "string" || !reference.trim()) {
      throw error(400, "Нужны реквизиты записи и документ.");
    }
    return mutate(owner, id, revision, ["attempting", "needs_action", "uncertain"], "confirmed", current => {
      editable(current);
      return { slot, reference, note: "", bytes };
    });
  }

  async function readDocument(owner, id) {
    checkId(id);
    const [row] = await sql`select id, document from booking_private.applications
      where owner_id = ${String(owner)} and id = ${id}`;
    requireRow(row);
    return row.document ? open(row.document, owner, row.id, "document") : null;
  }

  async function consumeLaunch(digest, expiresAt) {
    if (typeof digest !== "string" || !/^[a-f0-9]{64}$/i.test(digest)) return false;
    if (typeof expiresAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(expiresAt)) return false;
    const deadline = new Date(expiresAt);
    if (!Number.isFinite(deadline.getTime()) || deadline.toISOString().slice(0, 19) !== expiresAt.slice(0, 19)) return false;

    return sql.begin(async tx => {
      await tx`delete from booking_private.consumed_launches where expires_at <= statement_timestamp()`;
      const rows = await tx`insert into booking_private.consumed_launches (digest, expires_at)
        select ${Buffer.from(digest, "hex")}::bytea, ${deadline}::timestamptz
        where ${deadline}::timestamptz > clock_timestamp()
        on conflict (digest) do nothing returning 1`;
      return rows.length === 1;
    });
  }

  async function readFeed() {
    if (!feedOperator || !feedCategory) return [];
    const rows = await sql`with checked as (
      select c.city, c.checked_at, c.slots,
             dense_rank() over (partition by c.city order by c.checked_at desc) as freshness
      from posting.dates_checks c join posting.dates_routes r using (country, city)
      where c.country = 'FR' and c.city in ('moscow', 'spb', 'ekb') and r.status = 'verified'
        and c.operator = ${feedOperator} and c.category = ${feedCategory}
        and c.url in ('https://visa.vfsglobal.com/rus/ru/fra/dashboard',
                      'https://visa.vfsglobal.com/rus/ru/fra/book-an-appointment')
    )
    select city, checked_at, (array_agg(slots))[1] as slots from checked
    where freshness = 1 group by city, checked_at having count(distinct slots) = 1 order by city`;

    const category = "tourism-standard";
    return rows.filter(row => Array.isArray(row.slots)).map(row => {
      const slots = row.slots.filter(s => {
        if (!s || typeof s.date !== "string") return false;
        const day = new Date(s.date + "T00:00:00Z");
        return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === s.date
          && typeof s.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s.time)
          && Number.isSafeInteger(s.places) && s.places > 0;
      }).map(({ date, time, places }) => ({ city: row.city, date, time, places, category }));
      return {
        city: row.city, category, checkedAt: row.checked_at.toISOString(),
        complete: slots.length === row.slots.length, slots
      };
    });
  }

  return { create, list, get, edit, stop, claim, transition, saveDocument, readDocument, readFeed, consumeLaunch };
}
