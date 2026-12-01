import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { createStore } from "../store.mjs";
import { createBookingService } from "../service.mjs";
import { temporaryPostgres } from "./store-postgres.mjs";

let cluster, sql, store;
const key = randomBytes(32).toString("base64");
const owner = "test-owner-a", otherOwner = "test-owner-b";
const criteria = {
  cities: ["moscow"], dateFrom: "2027-02-01", dateTo: "2027-02-28", timeFrom: "09:00", timeTo: "17:30",
  weekdays: [1, 2, 3, 4, 5], excludedDates: [], mode: "review", email: "example@example.invalid",
  applicants: [{ firstName: "Example", lastName: "Traveller", passport: "TEST-UNISSUED", birthDate: "2000-01-01" }]
};
before(async () => {
  cluster = await temporaryPostgres();
  sql = cluster.sql;
  store = createStore(sql, key);
});
after(async () => { await cluster?.close(); });

test("create persists encrypted criteria and deduplicates simultaneously repeated owner requests", async () => {
  const [one, two] = await Promise.all([store.create(owner, criteria, "create-one"), store.create(owner, criteria, "create-one")]);
  assert.equal(one.id, two.id);
  assert.equal(one.status, "searching");
  assert.deepEqual(one.criteria, criteria);
  assert.deepEqual(await createStore(sql, key).get(owner, one.id), one);
  const separate = await store.create(otherOwner, criteria, "create-one");
  assert.notEqual(separate.id, one.id);
  assert.deepEqual((await store.list(owner)).map(item => item.id), [one.id]);
  await assert.rejects(store.get(otherOwner, one.id), { status: 404 });
  const [{ stored, readable }] = await sql`select row_to_json(a)::text as stored,
    has_schema_privilege('anon', 'booking_private', 'usage') as readable
    from booking_private.applications a where id = ${one.id}`;
  assert.equal(readable, false);
  assert.ok(!stored.includes(criteria.email) && !stored.includes(criteria.applicants[0].passport));
  await assert.rejects(createStore(sql, randomBytes(32).toString("base64")).get(owner, one.id));
});

const slot = { city: "moscow", date: "2027-02-02", time: "09:30", places: 1, category: "tourism-standard" };

test("older operator action records stay locked until their appointment is reconciled", async () => {
  const user = "legacy-provider-action";
  const draft = await store.create(user, criteria, "old");
  const attempted = await store.claim(user, draft.id, draft.revision, slot);
  await store.transition(user, draft.id, attempted.revision, "attempting", "needs_action", {
    note: "Оператор запросил личное действие. Откройте официальный кабинет и проверьте состояние записи."
  });
  const reopened = createStore(sql, key);
  const pending = await reopened.get(user, draft.id);
  assert.equal(pending.status, "uncertain");
  assert.equal((await reopened.list(user))[0].status, "uncertain");
  await assert.rejects(reopened.edit(user, draft.id, pending.revision, criteria), { status: 409 });
  await assert.rejects(reopened.stop(user, draft.id, pending.revision), { status: 409 });
  const service = createBookingService({ store: reopened });
  assert.equal((await service.reconcileAbsent(user, draft.id, pending.revision, { attested: true })).status, "stopped");
});

test("metadata checks preserve open edit and confirmation forms, while a changed offer rejects a stale confirmation", async () => {
  const user = "forms-metadata";
  let now = "2027-01-05T08:30:00.000Z", slots = [];
  const worker = createBookingService({
    store: { ...store, readFeed: () => [{ city: "moscow", category: slot.category, checkedAt: now, slots }] },
    now: () => new Date(now), deliver: async () => {}
  });
  const draft = await worker.create(user, criteria, "form");
  await worker.tick(user);
  const edited = await worker.edit(user, draft.id, draft.revision, { ...criteria, timeTo: "16:00" });
  await assert.rejects(worker.edit(user, draft.id, draft.revision, criteria), { status: 409 });
  slots = [slot];
  const [first] = await worker.tick(user);
  assert.equal(first.status, "needs_action");
  assert.ok(first.revision > edited.revision);
  const changedSlot = { ...slot, time: "11:30" };
  slots = [changedSlot];
  const [changed] = await worker.tick(user);
  assert.ok(changed.revision > first.revision);
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const input = { slot: changedSlot, bytes: await pdf.save(), reference: "SYNTHETIC", attested: true };
  await assert.rejects(worker.confirm(user, draft.id, first.revision, input), { status: 409 });
  now = "2027-01-05T08:31:00.000Z";
  const [refreshed] = await worker.tick(user);
  assert.equal(refreshed.checkedAt, now);
  assert.equal(refreshed.revision, changed.revision);
  assert.equal((await worker.confirm(user, draft.id, changed.revision, input)).status, "delivered");
});

test("two workers with different applications share a snapshot's places and continue with the next matching time", async () => {
  const checkedAt = "2027-01-09T08:30:00.000Z";
  const feedOperator = "Capacity fixture", feedCategory = "Test standard French tourism";
  const options = { feedOperator, feedCategory };
  const times = [];
  const makeWorker = () => createBookingService({
    store: createStore(sql, key, options), now: () => new Date(checkedAt),
    provider: { async book({ record, slot }) { times.push([record.id, slot.time]); return { status: "uncertain" }; } }
  });
  await sql`update posting.dates_routes set status = 'verified' where country = 'FR' and city = 'moscow'`;
  const windows = [{ ...slot, places: 2 }, { ...slot, time: "10:00", places: 5 }];
  await sql`insert into posting.dates_checks(country,city,operator,category,url,checked_at,slots)
    values ('FR','moscow',${feedOperator},${feedCategory},'https://visa.vfsglobal.com/rus/ru/fra/dashboard',${checkedAt},${sql.json(windows)})`;
  const [a, b] = [makeWorker(), makeWorker()];
  const groups = ["capacity-a", "capacity-b", "capacity-c", "capacity-d"];
  const applicants = [...criteria.applicants, { ...criteria.applicants[0], passport: "TEST-SECOND" }];
  for (const group of groups) await a.create(group, { ...criteria, applicants, mode: "auto" }, "separate");
  await Promise.all([a.tick(groups[0]), b.tick(groups[1])]);
  assert.deepEqual(times.map(([, time]) => time).sort(), ["09:30", "10:00"]);
  assert.equal(new Set(times.map(([id]) => id)).size, 2);
  await Promise.all([a.tick(groups[2]), b.tick(groups[3])]);
  await Promise.all(groups.map(group => makeWorker().tick(group)));
  assert.deepEqual(times.map(([, time]) => time).sort(), ["09:30", "10:00", "10:00"]);
  const records = (await Promise.all(groups.map(group => a.list(group)))).flat();
  assert.deepEqual(records.map(r => r.status).sort(), ["searching", "uncertain", "uncertain", "uncertain"]);
  await a.create("capacity-solo", { ...criteria, mode: "auto" }, "one-traveller");
  await b.tick("capacity-solo");
  assert.deepEqual(times.map(([, time]) => time).sort(), ["09:30", "10:00", "10:00", "10:00"]);
});

test("a slower worker cannot withdraw a fresh offer after a newer background check left its form open", async () => {
  const user = "concurrent-offer-refresh";
  const early = "2027-01-05T08:30:00.000Z", late = "2027-01-05T08:31:00.000Z";
  const snapshot = (checkedAt, slots) => [{ city: "moscow", category: slot.category, checkedAt, slots }];
  const worker = readFeed => createBookingService({
    store: { ...store, readFeed }, now: () => new Date(late)
  });
  const fast = worker(() => snapshot(late, [slot]));
  const draft = await fast.create(user, criteria, "delayed");
  const [first] = await worker(() => snapshot(early, [slot])).tick(user);
  const ready = Promise.withResolvers(), response = Promise.withResolvers();
  const slowPoll = worker(() => { ready.resolve(); return response.promise; }).tick(user);
  await ready.promise;
  const [newer] = await fast.tick(user);
  assert.equal(newer.revision, first.revision);
  response.resolve(snapshot(early, []));
  await slowPoll;
  const final = await fast.get(user, draft.id);
  assert.equal(final.status, "needs_action");
  assert.equal(final.checkedAt, late);
  assert.equal(final.revision, first.revision);
});

test("only one worker can claim a revision, stale edits and foreign operations fail, and stopping survives reopening", async () => {
  const row = await store.create(owner, criteria, "race");
  const changed = { ...criteria, timeTo: "15:45" };
  await assert.rejects(store.edit(otherOwner, row.id, row.revision, changed), { status: 404 });
  const edited = await store.edit(owner, row.id, row.revision, changed);
  assert.equal(edited.criteria.timeTo, "15:45");
  assert.ok(edited.revision > row.revision);
  await assert.rejects(store.stop(owner, row.id, row.revision), { status: 409 });
  const results = await Promise.allSettled([store.claim(owner, row.id, edited.revision, slot), store.claim(owner, row.id, edited.revision, slot)]);
  assert.deepEqual(results.map(x => x.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(results.find(x => x.status === "rejected").reason.status, 409);
  const claimed = results.find(x => x.status === "fulfilled").value;
  assert.equal(claimed.status, "attempting");
  assert.deepEqual(claimed.slot, slot);
  await assert.rejects(store.stop(owner, row.id, claimed.revision), { status: 409 });
  const review = await store.transition(owner, row.id, claimed.revision, "attempting", "needs_action", { note: "Test note", checkedAt: "2027-01-05T09:00:00Z" });
  assert.equal(review.note, "Test note");
  assert.equal(review.checkedAt, "2027-01-05T09:00:00.000Z");
  await assert.rejects(store.transition(owner, row.id, review.revision, "searching", "expired"), { status: 409 });
  const stopped = await store.stop(owner, row.id, review.revision);
  assert.equal((await createStore(sql, key).get(owner, row.id)).status, "stopped");
  await assert.rejects(store.claim(owner, row.id, stopped.revision, slot), { status: 409 });
});

test("confirmation persists the original PDF exactly once and only the owner can retrieve it", async () => {
  const one = await store.create(owner, criteria, "confirm-once");
  const claimed = await store.claim(owner, one.id, one.revision, slot);
  const bytes = Buffer.from("%PDF-1.4\nSYNTHETIC-LOCAL-TEST\n%%EOF");
  const original = { slot, reference: "TEST-REFERENCE", bytes };
  const result = await Promise.allSettled([
    store.saveDocument(owner, one.id, claimed.revision, original),
    store.saveDocument(owner, one.id, claimed.revision, original)
  ]);
  assert.equal(result.find(item => item.status === "rejected").reason.status, 409);
  const confirmed = result.find(item => item.status === "fulfilled").value;
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.hasDocument, true);
  assert.equal(confirmed.reference, original.reference);
  await assert.rejects(store.saveDocument(owner, one.id, confirmed.revision, original), { status: 409 });
  const uncertain = await store.transition(owner, one.id, confirmed.revision, "confirmed", "uncertain", { note: "Delivery status unknown" });
  await assert.rejects(store.saveDocument(owner, one.id, uncertain.revision, original), { status: 409 });
  const reopened = createStore(sql, key);
  assert.deepEqual(Buffer.from(await reopened.readDocument(owner, one.id)), bytes);
  await assert.rejects(reopened.readDocument(otherOwner, one.id), { status: 404 });
  await assert.rejects(reopened.transition(owner, one.id, uncertain.revision, "uncertain", "uncertain", { reference: "changed" }), { status: 409 });
  const [{ document, private_data }] = await sql`select document, private_data from booking_private.applications where id = ${one.id}`;
  assert.equal(document.includes(bytes), false);
  assert.equal(private_data.includes(Buffer.from(original.reference)), false);
  assert.equal(private_data.includes(Buffer.from(criteria.applicants[0].passport)), false);
  assert.equal(private_data.includes(Buffer.from(criteria.email)), false);
});

test("feed reads the newest full verified FR snapshot for the exact configured VFS standard route", async () => {
  const dashboard = "https://visa.vfsglobal.com/rus/ru/fra/dashboard";
  const official = "https://visa.vfsglobal.com/rus/ru/fra/book-an-appointment";
  const labels = { feedOperator: "Test VFS operator", feedCategory: "Test ordinary short-stay tourism" };
  const timestamp = new Date("2027-01-05T09:00:00Z");
  const known = { date: "2027-02-02", time: "09:30", places: 4 };
  async function check(city, url, custom = {}) {
    const entry = { country: "FR", operator: labels.feedOperator, category: labels.feedCategory, slots: [known], timestamp, ...custom };
    await sql`insert into posting.dates_checks(country,city,operator,category,url,checked_at,slots) values
      (${entry.country}, ${city}, ${entry.operator}, ${entry.category}, ${url}, ${entry.timestamp}, ${sql.json(entry.slots)})`;
  }
  await sql`update posting.dates_routes set status = 'verified' where city in ('moscow','spb','kazan')`;
  await check("moscow", dashboard, { timestamp: new Date("2027-01-05T08:59:00Z"), slots: [{ ...known, places: 1 }] });
  await check("moscow", official);
  await check("spb", official, { slots: [] });
  await check("ekb", official);
  await check("kazan", official);
  await check("spb", official, { country: "IT" });
  await check("spb", official, { category: labels.feedCategory + " premium" });
  await check("spb", official, { operator: labels.feedOperator + " other" });
  await check("spb", dashboard + "?redirect=elsewhere");
  await check("spb", "https://visa.vfsglobal.com.example.invalid/rus/ru/fra/dashboard");
  await check("spb", "https://visa.vfsglobal.com/rus/ru/ita/dashboard");
  assert.deepEqual(await store.readFeed(), []);
  const checkedAt = timestamp.toISOString();
  assert.deepEqual(await createStore(sql, key, labels).readFeed(), [
    { city: "moscow", category: "tourism-standard", checkedAt, complete: true, slots: [{ ...slot, places: 4 }] },
    { city: "spb", category: "tourism-standard", checkedAt, complete: true, slots: [] }
  ]);
});

test("a partial snapshot keeps usable slots, while contradictory official snapshots suppress the city", async () => {
  const dashboard = "https://visa.vfsglobal.com/rus/ru/fra/dashboard";
  const official = "https://visa.vfsglobal.com/rus/ru/fra/book-an-appointment";
  const feedOperator = "Synthetic VFS";
  const feedCategory = "Synthetic verified standard";
  const checkedAt = "2027-01-05T10:00:00.000Z";
  const valid = { date: "2027-02-02", time: "09:30", places: 3 };
  const missingTime = { date: "2027-02-03", time: "", places: 2 };
  const missingCapacity = { date: "2027-02-04", time: "11:00", places: null };
  async function insert(city, url, slots) {
    await sql`insert into posting.dates_checks(country,city,operator,category,url,checked_at,slots)
      values ('FR', ${city}, ${feedOperator}, ${feedCategory}, ${url}, ${checkedAt}, ${sql.json(slots)})`;
  }
  await sql`update posting.dates_routes set status = 'verified' where country = 'FR' and city in ('moscow','spb','ekb')`;
  await insert("moscow", official, [valid, missingTime, missingCapacity]);
  await insert("spb", dashboard, []);
  await insert("spb", official, [valid]);
  await insert("ekb", official, [missingTime, missingCapacity]);
  const feed = await createStore(sql, key, { feedOperator, feedCategory }).readFeed();
  assert.deepEqual(feed, [
    { city: "ekb", category: "tourism-standard", checkedAt, complete: false, slots: [] },
    { city: "moscow", category: "tourism-standard", checkedAt, complete: false,
      slots: [{ city: "moscow", category: "tourism-standard", ...valid }] }
  ]);
});

test("two workers can exchange a Telegram launch only once, and expired launches are refused and purged", async () => {
  const digest = randomBytes(32).toString("hex");
  const expired = randomBytes(32).toString("hex");
  const future = new Date(Date.now() + 60000).toISOString();
  const past = new Date(Date.now() - 60000).toISOString();
  const otherWorker = createStore(sql, key);
  assert.deepEqual((await Promise.all([
    store.consumeLaunch(digest, future), otherWorker.consumeLaunch(digest, future)
  ])).sort(), [false, true]);
  assert.equal(await otherWorker.consumeLaunch(digest.toUpperCase(), future), false);
  assert.equal(await store.consumeLaunch(expired, past), false);
  assert.equal(await store.consumeLaunch("invalid", future), false);
  assert.equal(await store.consumeLaunch(expired, "no-date"), false);
  const one = await sql`select * from booking_private.consumed_launches`;
  assert.equal(one.length, 1);
  assert.deepEqual(Object.keys(one[0]).sort(), ["digest", "expires_at"]);
  assert.equal(one[0].digest.toString("hex"), digest);
  await sql`update booking_private.consumed_launches set expires_at = ${past} where digest = ${one[0].digest}`;
  assert.equal(await store.consumeLaunch(expired, past), false);
  assert.equal((await sql`select digest from booking_private.consumed_launches`).length, 0);
});

test("claim saves the winning check time atomically, preserving the previous check time when omitted", async () => {
  const firstTime = "2027-01-05T08:00:00.000Z";
  const secondTime = "2027-01-05T08:05:00.000Z";
  const one = await store.create(owner, criteria, "claim-with-check");
  const claimed = await store.claim(owner, one.id, one.revision, slot, firstTime);
  assert.equal(claimed.checkedAt, firstTime);
  assert.equal(claimed.revision, one.revision + 1);
  await assert.rejects(store.claim(owner, one.id, one.revision, slot, secondTime), { status: 409 });
  assert.equal((await store.get(owner, one.id)).checkedAt, firstTime);

  const two = await store.create(owner, criteria, "claim-without-check");
  const prior = await store.transition(owner, two.id, two.revision, "searching", "searching", { checkedAt: secondTime });
  const legacy = await store.claim(owner, two.id, prior.revision, slot);
  assert.equal(legacy.checkedAt, secondTime);
});
