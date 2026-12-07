import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { createBookingService } from "../service.mjs";

const owner = "test-owner";
const start = "2026-12-01T08:00:00.000Z";
const applicants = [
  { firstName: "Test", lastName: "One", passport: "TEST001", birthDate: "1990-02-28" },
  { firstName: "Test", lastName: "Two", passport: "TEST002", birthDate: "2016-02-29" }
];
const criteria = {
  cities: ["moscow", "spb", "ekb"], dateFrom: "2026-12-01", dateTo: "2026-12-10",
  timeFrom: "10:00", timeTo: "17:00", weekdays: [1, 2, 3, 4, 5], excludedDates: ["2026-12-03"],
  mode: "auto", email: "test@example.invalid", applicants
};
const slot = { city: "moscow", date: "2026-12-02", time: "10:00", places: 2, category: "tourism-standard" };
const fixture = await PDFDocument.create();
fixture.addPage().drawText("Synthetic appointment for local testing");
const pdf = Buffer.from(await fixture.save());
const reference = "TEST-REFERENCE";
const complete = { status: "confirmed", slot, bytes: pdf, reference, passports: ["TEST002", "TEST001"] };

function harness({ provider, deliver = async () => {} } = {}) {
  let clock = new Date(start);
  let feed = [];
  const rows = new Map();
  const docs = new Map();
  let sequence = 0;
  const failure = status => Object.assign(new Error("private-database-detail"), { status });
  const get = (user, id) => {
    const row = rows.get(id);
    if (row?.owner !== user) throw failure(404);
    return structuredClone(row.record);
  };
  const update = (user, id, revision, from, to, patch = {}) => {
    const row = get(user, id);
    if (![from].flat().includes(row.status) || row.revision !== revision) throw failure(409);
    Object.assign(row, patch, { revision: revision + 1, status: to, updatedAt: clock.toISOString() });
    rows.get(id).record = row;
    return structuredClone(row);
  };
  const store = {
    get, list: user => [...rows.values()].filter(row => row.owner === user).map(row => structuredClone(row.record)),
    create(user, form, key) {
      const existing = [...rows.values()].find(row => row.owner === user && row.key === key);
      if (existing) return structuredClone(existing.record);
      const id = String(++sequence);
      rows.set(id, { owner: user, key, record: { id, status: "searching", revision: 1, criteria: form, slot: null,
        reference: null, checkedAt: null, note: "", hasDocument: false, updatedAt: clock.toISOString() } });
      return get(user, id);
    },
    edit: (u, id, rev, form) => update(u, id, rev, ["searching", "needs_action"], "searching", { criteria: form }),
    stop: (u, id, rev) => update(u, id, rev, ["searching", "needs_action"], "stopped"),
    claim: (u, id, rev, selected, checkedAt) => update(u, id, rev, "searching", "attempting",
      { slot: selected, ...(checkedAt ? { checkedAt } : {}) }),
    transition: update,
    saveDocument(u, id, rev, { slot: selected, reference: ref, bytes }) {
      const row = update(u, id, rev, ["attempting", "needs_action", "uncertain"], "confirmed",
        { slot: selected, reference: ref, hasDocument: true, note: "" });
      docs.set(id, Buffer.from(bytes));
      return row;
    },
    readDocument(u, id) { get(u, id); return docs.get(id); },
    readFeed() { if (feed instanceof Error) throw feed; return feed; }
  };
  const options = { store, provider, deliver, now: () => clock };
  return { store, service: createBookingService(options), restart: () => createBookingService(options),
    clock: value => { clock = new Date(value); }, feed: value => { feed = value; } };
}

function snapshot(city, slots, checkedAt = start) {
  return { city, category: "tourism-standard", checkedAt, slots };
}

test("an older automatic customer request cannot submit or deliver a receipt from preparation", async () => {
  let submits = 0, preparations = 0, documents = 0;
  const provider = { book: async () => { submits++; return complete; } };
  const h = harness({ provider, deliver: async () => { documents++; } });
  h.store.create(owner, { ...criteria, intakeRequestId: "old-request" }, "fr_vfs");
  h.feed([snapshot(slot.city, [slot])]);
  assert.equal((await h.service.tick(owner))[0].status, "searching");
  provider.prepare = async () => { preparations++; return complete; };
  assert.equal((await h.service.tick(owner))[0].status, "uncertain");
  assert.equal((await h.restart().tick(owner))[0].hasDocument, false);
  assert.equal(submits, 0);
  assert.equal(preparations, 1);
  assert.equal(documents, 0);
});

test("an explicitly rejected slot waits for a new offer, and an ambiguous second attempt is never replayed", async () => {
  let attempts = 0;
  const provider = {book:async () => {
    if (++attempts === 1) return {status:"unavailable",bookingCreated:false};
    throw Error("response lost");
  }};
  const {service,feed} = harness({provider});
  await service.create(owner, criteria, "rejected-slot");
  feed([snapshot("moscow", [slot])]);
  assert.equal((await service.tick(owner))[0].status, "searching");
  await service.tick(owner);
  assert.equal(attempts, 1);
  feed([snapshot("moscow", [slot, {...slot,time:"12:15"}])]);
  assert.equal((await service.tick(owner))[0].status, "uncertain");
  await service.tick(owner);
  assert.equal(attempts, 2);
});

test("a manual offer follows fresh checks, disappears when unverified and expires at the local deadline", async () => {
  const { service, feed, clock } = harness();
  const draft = await service.create(owner, { ...criteria, cities: ["moscow"], mode: "review" }, "manual-offer");
  const poll = async () => (await service.tick(owner)).find(row => row.id === draft.id);
  feed([snapshot("moscow", [slot])]);
  const first = await poll();
  assert.equal(first.status, "needs_action");
  const later = { ...slot, time: "11:30" };
  const fresh = "2026-12-01T08:01:00.000Z";
  clock(fresh);
  feed([snapshot("moscow", [later], fresh)]);
  const replaced = await poll();
  assert.deepEqual(replaced.slot, later);
  assert.ok(replaced.revision > first.revision);
  feed(new Error("unavailable"));
  const withdrawn = await poll();
  assert.equal(withdrawn.status, "searching");
  assert.equal(withdrawn.slot, null);
  assert.match(withdrawn.note, /источник.*недоступен/i);
  feed([snapshot("moscow", [later], fresh)]);
  assert.equal((await poll()).status, "needs_action");
  feed([snapshot("moscow", [], fresh)]);
  assert.equal((await poll()).slot, null);
  feed([snapshot("moscow", [later], fresh)]);
  assert.equal((await poll()).status, "needs_action");
  clock("2026-12-10T14:00:01.000Z");
  const expired = await poll();
  assert.equal(expired.status, "expired");
  assert.equal(expired.slot, null);
});

test("private applications reject invalid conditions and applicant data before search or edit", async () => {
  const { service } = harness();
  for (const change of [
    { cities: ["unknown"] }, { weekdays: [0] }, { timeFrom: "25:00" }, { dateFrom: "2026-02-30" },
    { dateTo: "2026-11-25" }, { excludedDates: ["tomorrow"] }, { mode: "default" }, { email: "unknown" },
    { applicants: [] }, { applicants: [{ ...applicants[0], birthDate: "2028-01-01" }] },
    { applicants: [{ ...applicants[0], lastName: "" }] },
    { applicants: [applicants[0], { ...applicants[1], passport: "test001" }] }
  ]) {
    await assert.rejects(async () => service.create(owner, { ...criteria, ...change }, "invalid"), { status: 400 });
  }
  const record = await service.create(owner, criteria, "once");
  assert.equal((await service.create(owner, criteria, "once")).id, record.id);
  await assert.rejects(async () => service.edit(owner, record.id, record.revision, { ...criteria, mode: "" }), { status: 400 });
  await assert.rejects(async () => service.get("other", record.id), { status: 404 });
  assert.equal((await service.list(owner)).length, 1);
});


test("search distinguishes coverage, uses current group capacity, city time and inclusive limits, then expires", async () => {
  const { service, feed, clock } = harness();
  const req = await service.create(owner, { ...criteria, mode: "review" }, "review");
  const read = () => service.get(owner, req.id);
  await service.tick(owner);
  assert.match((await read()).note, /нет свежих проверенных данных/i);
  assert.equal((await read()).checkedAt, null);
  const windows = [
    { ...slot, places: 1, date: "2026-12-10", time: "17:00" }, { ...slot, date: "2026-12-01", time: "10:59" },
    { ...slot, date: "2026-12-03" }, { ...slot, date: "2026-12-05" }, { ...slot, time: "17:01" },
    { ...slot, date: "2026-12-11" }, { ...slot, category: "premium" }
  ];
  feed([snapshot("moscow", windows), snapshot("spb", []), snapshot("ekb", [{ ...slot, city: "ekb", date: "2026-12-01", time: "12:59" }])]);
  await service.tick(owner);
  const checked = await read();
  assert.equal(checked.status, "searching");
  assert.equal(checked.checkedAt, start);
  assert.match(checked.note, /подходящих мест.*нет/i);
  feed([{ ...snapshot("moscow", []), complete: false }, snapshot("spb", []), snapshot("ekb", [])]);
  await service.tick(owner);
  assert.doesNotMatch((await read()).note, /подходящих мест.*нет/i);
  feed(new Error("private upstream error"));
  await service.tick(owner);
  assert.equal((await read()).checkedAt, start);
  assert.match((await read()).note, /нет свежих проверенных данных/i);
  clock("2026-12-01T08:10:00.000Z");
  feed([snapshot("moscow", [slot])]);
  await service.tick(owner);
  assert.equal((await read()).status, "searching", "stale data");
  feed([snapshot("moscow", [slot], "2026-12-01T08:11:00Z")]);
  await service.tick(owner);
  assert.equal((await read()).status, "searching", "future snapshot");
  const changed = { ...slot, date: "2026-12-10", time: "17:00" };
  feed([{ ...snapshot("moscow", [changed], "2026-12-01T08:10:00Z"), complete: false }]);
  await service.tick(owner);
  assert.equal((await read()).status, "needs_action");
  assert.deepEqual((await read()).slot, changed);
  const ending = await service.create(owner, { ...criteria, cities: ["ekb", "moscow"], dateTo: "2026-12-01" }, "expiry");
  feed([]);
  clock("2026-12-01T13:30:00.000Z");
  await service.tick(owner);
  assert.equal((await service.get(owner, ending.id)).status, "searching", "17:00 still ahead in Moscow");
  clock("2026-12-01T14:01:00.000Z");
  await service.tick(owner);
  assert.equal((await service.get(owner, ending.id)).status, "expired");
});


test("manual confirmation verifies the whole group and source PDF; a double click delivers the original only once", async () => {
  const deliveries = [];
  const { service } = harness({ deliver: async (user, bytes, r) => deliveries.push([user, Buffer.from(bytes), r.reference]) });
  const record = await service.create(owner, criteria, "offline");
  const input = { slot, bytes: pdf, reference, attested: true };
  for (const bad of [
    { attested: false }, { bytes: Buffer.from("discarded upload") }, { bytes: Buffer.from("%PDF-1.7\ntruncated") },
    { reference: "" }, { slot: { ...slot, places: 1 } }, { slot: { ...slot, category: "premium" } },
    { slot: { ...slot, date: "2026-12-03" } }
  ]) {
    await assert.rejects(async () => service.confirm(owner, record.id, record.revision, { ...input, ...bad }), { status: 400 });
    assert.equal((await service.get(owner, record.id)).revision, record.revision);
  }
  const results = await Promise.allSettled([1, 2].map(() => service.confirm(owner, record.id, record.revision, input)));
  assert.equal(results.filter(r => r.status === "fulfilled" && r.value.status === "delivered").length, 1);
  assert.equal(results.filter(r => r.status === "rejected" && r.reason.status === 409).length, 1);
  assert.deepEqual(deliveries, [[owner, pdf, reference]]);
  const saved = await service.get(owner, record.id);
  assert.equal(saved.hasDocument, true);
  await assert.rejects(async () => service.send(owner, saved.id, saved.revision), { status: 409 });
  await assert.rejects(async () => service.confirm("other", saved.id, saved.revision, input), { status: 404 });
});


test("only a claimed automatic request books; verify the exact official result and never retry unresolved outcomes", async () => {
  for (const [outcome, expected] of [
    [complete, "delivered"], [{ status: "needs_action" }, "uncertain"],
    [{ ...complete, passports: ["TEST001", "TEST001"] }, "uncertain"],
    [{ ...complete, slot: { ...slot, city: "spb" } }, "uncertain"],
    [{ ...complete, bytes: Buffer.from("error") }, "uncertain"], [new Error("sensitive external data"), "uncertain"],
    [{ status: "unknown" }, "uncertain"]
  ]) {
    let attempts = 0;
    const deliveries = [];
    const { service, feed } = harness({ provider: { async book({ record, slot: requested, attemptKey }) {
      attempts++;
      assert.equal(record.status, "attempting");
      assert.deepEqual(requested, slot);
      assert.ok(attemptKey);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    } }, deliver: async (user, bytes) => deliveries.push([user, Buffer.from(bytes)]) });
    const request = await service.create(owner, criteria, "app");
    feed([snapshot("moscow", [slot])]);
    await Promise.all([service.tick(owner), service.tick(owner)]);
    await service.tick(owner);
    const record = await service.get(owner, request.id);
    assert.equal(record.status, expected);
    assert.equal(attempts, 1);
    assert.equal(record.checkedAt, start);
    assert.equal(record.hasDocument, expected === "delivered");
    assert.deepEqual(deliveries, expected === "delivered" ? [[owner, pdf]] : []);
    assert.doesNotMatch(record.note, /sensitive|TEST00/);
    if (outcome?.status === "needs_action") {
      assert.match(record.note, /оператор запросил/i);
      await assert.rejects(service.edit(owner, record.id, record.revision, criteria), { status: 409 });
      await assert.rejects(service.stop(owner, record.id, record.revision), { status: 409 });
      assert.equal((await service.reconcileAbsent(owner, record.id, record.revision, { attested: true })).status, "stopped");
      await service.tick(owner);
      assert.equal(attempts, 1);
    }
  }
  for (const [mode, provider] of [["review", { book: assert.fail }], ["auto", undefined]]) {
    const { service, feed } = harness({ provider });
    const record = await service.create(owner, { ...criteria, mode }, "manual");
    feed([snapshot("moscow", [slot])]);
    await service.tick(owner);
    const pending = await service.get(owner, record.id);
    assert.equal(pending.status, "needs_action");
    assert.match(pending.note, /кабинет/i);
  }
});


test("restarts recover stalled booking and delivery without replay, resending a saved file only on explicit action", async () => {
  for (const stage of ["booking", "delivery"]) {
    const entered = Promise.withResolvers();
    const finish = Promise.withResolvers();
    let attempts = 0;
    let sends = 0;
    const { service, feed, clock, restart } = harness({
      provider: { async book() { attempts++; if (stage === "booking") { entered.resolve(); await finish.promise; } return complete; } },
      deliver: async () => { sends++; if (stage === "delivery") { entered.resolve(); await finish.promise; } }
    });
    const r = await service.create(owner, criteria, "crash");
    feed([snapshot("moscow", [slot])]);
    const inFlight = service.tick(owner);
    await entered.promise;
    const replacement = restart();
    await replacement.tick(owner);
    assert.equal((await replacement.get(owner, r.id)).status, stage === "booking" ? "attempting" : "delivering");
    clock("2026-12-01T08:30:00.000Z");
    await replacement.tick(owner);
    await replacement.tick(owner);
    const uncertain = await replacement.get(owner, r.id);
    assert.equal(uncertain.status, "uncertain");
    assert.equal(uncertain.hasDocument, stage === "delivery");
    finish.resolve();
    await inFlight;
    assert.equal((await replacement.get(owner, r.id)).status, "uncertain");
    assert.equal(attempts, 1);
    assert.equal(sends, stage === "delivery" ? 1 : 0);
    if (stage === "delivery") {
      assert.equal((await replacement.send(owner, r.id, uncertain.revision)).status, "delivered");
      assert.equal(sends, 2);
    } else {
      await assert.rejects(() => replacement.send(owner, r.id, uncertain.revision), { status: 409 });
    }
  }

  for (const definitelyNotSent of [false, true]) {
    let sends = 0;
    const { service, restart } = harness({ deliver: async () => {
      if (++sends === 1) throw Object.assign(new Error("private-delivery-error"), { definitelyNotSent });
    } });
    const r = await service.create(owner, criteria, "delivery-error");
    const after = await service.confirm(owner, r.id, r.revision, { slot, bytes: pdf, reference, attested: true });
    assert.equal(after.status, definitelyNotSent ? "confirmed" : "uncertain");
    assert.doesNotMatch(after.note, /private/);
    const resumed = restart();
    await resumed.tick(owner);
    assert.equal(sends, 1);
    assert.equal((await resumed.send(owner, after.id, after.revision)).status, "delivered");
    assert.equal(sends, 2);
  }
});


test("an appointment start one second in the past cannot be automatically booked in either city", async () => {
  let attempts = 0;
  const { service, feed, clock } = harness({ provider: { book() { attempts++; return complete; } } });
  const r = await service.create(owner, criteria, "seconds");
  clock("2026-12-01T08:00:01.000Z");
  feed([
    snapshot("moscow", [{ ...slot, date: "2026-12-01", time: "11:00" }]),
    snapshot("ekb", [{ ...slot, city: "ekb", date: "2026-12-01", time: "13:00" }])
  ]);
  await service.tick(owner);
  assert.equal(attempts, 0);
  assert.equal((await service.get(owner, r.id)).status, "searching");
});


test("a verified existing booking can deliver its original document after the appointment started", async () => {
  let attempts = 0;
  const deliveries = [];
  const { service, feed, clock } = harness({
    provider: { async book() { attempts++; throw new Error("temporary outage"); } },
    deliver: async (user, bytes) => deliveries.push([user, Buffer.from(bytes)])
  });
  const r = await service.create(owner, criteria, "late-confirmation");
  feed([snapshot("moscow", [slot])]);
  await service.tick(owner);
  const pending = await service.get(owner, r.id);
  assert.equal(pending.status, "uncertain");
  clock("2026-12-02T07:00:01.000Z");
  const input = { slot, bytes: pdf, reference, attested: true };
  await assert.rejects(() => service.confirm(owner, r.id, pending.revision,
    { ...input, slot: { ...slot, date: "2026-12-03" } }), { status: 400 });
  const delivered = await service.confirm(owner, r.id, pending.revision, input);
  assert.equal(delivered.status, "delivered");
  assert.deepEqual(deliveries, [[owner, pdf]]);
  assert.equal(attempts, 1);
});

test("an unreadable feed is reported as an outage while the last successful check stays visible", async () => {
  const { service, feed, clock } = harness();
  const req = await service.create(owner, { ...criteria, cities: ["moscow"] }, "source-failure");
  feed([snapshot("moscow", [])]);
  await service.tick(owner);
  const first = await service.get(owner, req.id);
  assert.equal(first.checkedAt, start);
  assert.match(first.note, /подходящих мест.*нет/i);
  clock("2026-12-01T08:06:00Z");
  feed([]);
  await service.tick(owner);
  const empty = await service.get(owner, req.id);
  feed(new Error("private feed details"));
  await service.tick(owner);
  const failed = await service.get(owner, req.id);
  assert.notEqual(failed.note, empty.note);
  assert.match(failed.note, /источник.*недоступен/i);
  assert.doesNotMatch(failed.note, /private|подходящих мест.*нет/i);
  assert.equal(failed.checkedAt, first.checkedAt);
});


test("header and end markers alone do not make an uploaded PDF a readable appointment document", async () => {
  const { service } = harness();
  const req = await service.create(owner, criteria, "invalid-pdf");
  const empty = await PDFDocument.create();
  const invalidFiles = [Buffer.from("%PDF-1.7\nblank data\n%%EOF\n"), await empty.save({ addDefaultPage: false })];
  for (const bytes of invalidFiles) {
    const input = { slot, bytes, reference, attested: true };
    await assert.rejects(() => service.confirm(owner, req.id, req.revision, input), { status: 400 });
  }
  const untouched = await service.get(owner, req.id);
  assert.equal(untouched.status, "searching");
  assert.equal(untouched.hasDocument, false);
});


test("expiry stops the search while allowing an existing appointment to be verified and delivered later", async () => {
  const deliveries = [];
  const { service, clock } = harness({ deliver: async (_, bytes) => deliveries.push(Buffer.from(bytes)) });
  const req = await service.create(owner, criteria, "expired-booking");
  clock("2026-12-12T12:30:00Z");
  await service.tick(owner);
  const expired = await service.get(owner, req.id);
  assert.equal(expired.status, "expired");
  const input = { slot, bytes: pdf, reference, attested: true };
  await assert.rejects(() => service.confirm(owner, req.id, req.revision, input), { status: 409 });
  const delivered = await service.confirm(owner, req.id, expired.revision, input);
  assert.equal(delivered.status, "delivered");
  assert.deepEqual(deliveries, [pdf]);
});


test("only a personally verified missing appointment closes an uncertain booking without trying to book again", async () => {
  let attempts = 0;
  const { service, feed } = harness({ provider: { async book() { attempts++; return { status: "uncertain" }; } } });
  const initial = await service.create(owner, criteria, "absent");
  feed([snapshot("moscow", [slot])]);
  await service.tick(owner);
  const waiting = await service.get(owner, initial.id);
  assert.equal(waiting.status, "uncertain");
  await assert.rejects(() => service.reconcileAbsent("other", initial.id, waiting.revision, { attested: true }), { status: 404 });
  await assert.rejects(() => service.reconcileAbsent(owner, initial.id, waiting.revision, { attested: false }), { status: 400 });
  await assert.rejects(() => service.reconcileAbsent(owner, initial.id, initial.revision, { attested: true }), { status: 409 });
  const done = await service.reconcileAbsent(owner, initial.id, waiting.revision, { attested: true });
  assert.equal(done.status, "stopped");
  await assert.rejects(() => service.reconcileAbsent(owner, initial.id, waiting.revision, { attested: true }), { status: 409 });
  await service.tick(owner);
  assert.equal(attempts, 1);

  const delivery = harness({ deliver() { throw new Error("unknown delivery"); } }).service;
  const draft = await delivery.create(owner, criteria, "delivery");
  const unclear = await delivery.confirm(owner, draft.id, draft.revision, { slot, bytes: pdf, reference, attested: true });
  await assert.rejects(() => delivery.reconcileAbsent(owner, draft.id, unclear.revision, { attested: true }), { status: 409 });
  assert.equal((await delivery.get(owner, draft.id)).hasDocument, true);
});

