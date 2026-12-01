import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";

const columns = "id, owner_id, revision, status, private_data, document is not null as has_document, checked_at, created_at, updated_at";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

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
    return {
      id: row.id, revision: row.revision, status: row.status, ...data, hasDocument: row.has_document,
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
  async function mutate(owner, id, revision, from, to, change) {
    checkId(id);
    const expected = Array.isArray(from) ? from : [from];
    return sql.begin(async tx => {
      const [raw] = await tx`select ${tx.unsafe(columns)} from booking_private.applications
        where owner_id = ${String(owner)} and id = ${id} for update`;
      const current = record(requireRow(raw));
      if (current.revision !== revision || !expected.includes(current.status)) {
        throw error(409, "Заявка уже изменилась. Обновите карточку.");
      }
      const updates = change(current);
      const { criteria, slot, reference, note, checkedAt } = { ...current, ...updates };
      const encrypted = privateBytes({ criteria, slot, reference, note }, owner, raw.id);
      const documentUpdate = updates.bytes ? tx`, document = ${seal(updates.bytes, owner, raw.id, "document")}` : tx``;
      const [next] = await tx`update booking_private.applications
        set private_data = ${encrypted}, checked_at = ${checkedAt}, status = ${to},
            revision = revision + 1, updated_at = clock_timestamp() ${documentUpdate}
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

  function claim(owner, id, revision, slot, checkedAt) {
    return mutate(owner, id, revision, "searching", "attempting", current => {
      editable(current);
      return { slot, note: "", checkedAt: checkedAt ?? current.checkedAt };
    });
  }

  async function transition(owner, id, revision, from, to, patch = {}) {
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
    });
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
