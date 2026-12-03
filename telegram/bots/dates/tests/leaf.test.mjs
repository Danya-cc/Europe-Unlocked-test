import test from "node:test";
import assert from "node:assert/strict";
import { collectMoscow } from "../../../../supabase/functions/dates-bot/leaf.mjs";
import { almavivaRoutes, vmsUpdate, vmsCard } from "../../../../supabase/functions/dates-bot/vms-delivery.mjs";

const now = Date.parse("2026-12-02T11:00:00Z");
const row = {uuid:"69ae297f-e215-4b52-81d8-5062254eb02c",providerName:"Альмавива",city:"Москва",category:"Tourism - C · Premium",phase:"live"};
const day = {date:"2026-12-28",lastSeen:now,available:true,times:["10:30","11:00"]};
const view = {uuid:row.uuid,phase:"live",endedAt:null,provider:"almaviva",lastSeenAt:now,
  direction:{mission:"ita",city:row.city,category:row.category}, days:[day,{...day,date:"2026-12-22",available:false}]};
function pages(detail) {
  return async url => {
    if (url.includes("/slot_drop/")) return {state:"ok",view:detail};
    const italy = url.includes("/italiya/");
    return {state:"ok",missionCode:italy ? "ita":"fra",city:{slug:"moskva"},summary:{rows:italy ? [row,row]:[]}};
  };
}
test("one draft per live event, only open dates and appointment times", async () => {
  const run = () => collectMoscow(pages(view),now);
  const report = (await run()).find(r=>r.provider==="almaviva");
  assert.deepEqual(await run(),await run());
  assert.equal(report.drafts.length,1);
  const [draft] = report.drafts;
  assert.deepEqual(draft.slots.map(s=>[s.date,s.time]),[["2026-12-28","10:30"],["2026-12-28","11:00"]]);
  assert.match(draft.cards[0].text,/10:30, 11:00/);
  assert.match(draft.cards[0].text,/Premium/);
});
test("closed, stale and unreadable pages never produce available dates",async () => {
  for (const [detail,status] of [[{...view,phase:"closed"},"no_live_cards"],[{...view,lastSeenAt:now-3600000},"stale"],[{...view,days:[{...day,available:null}]},"error"]]) {
    const reports = await collectMoscow(pages(detail),now);
    const result = reports.find(r=>r.provider==="almaviva");
    assert.equal(result.status,status);
    assert.deepEqual(result.drafts,[]);
    assert.equal(reports.find(r=>r.provider==="vfs").status,"no_live_cards");
  }
  const failed = await collectMoscow(async ()=>{throw new Error("HTTP 503");},now);
  assert.ok(failed.every(r=>r.status==="error" && !r.drafts.length));
});

test("Almaviva categories can advertise the same time independently and suppress their own repeats", async () => {
  const [standard,premium] = almavivaRoutes;
  const normalRow = {...row, uuid:"69ae297f-e215-4b52-81d8-5062254eb020",category:standard.category};
  const read = async url => {
    if (url.endsWith(normalRow.uuid)) return {state:"ok",view:{...view,uuid:normalRow.uuid,direction:{...view.direction,category:standard.category}}};
    if (url.includes("/italiya/")) return {state:"ok",missionCode:"ita",city:{slug:"moskva"},summary:{rows:[row,normalRow]}};
    return pages(view)(url);
  };
  const report = (await collectMoscow(read,now)).find(r=>r.provider === "almaviva");
  const preview = {...report,category_statuses:report.categoryStatuses};
  for (const route of [standard,premium]) {
    const first = vmsUpdate(preview,[],now,route);
    assert.equal(first.added.length,2);
    assert.deepEqual(vmsUpdate(preview,first.current,now,route).added,[]);
    const card = vmsCard(first.current,first.observed,route);
    assert.ok(card.text.includes(route.label));
    assert.match(card.text,/10:30 · 11:00/);
    assert.deepEqual(card.reply_markup.inline_keyboard.flat(),[{text:"Открыть запись в Almaviva",url:"https://visa.almaviva-russia.ru/appointment"}]);
  }
  const stale = (await collectMoscow(url => url.endsWith(row.uuid)
    ? Promise.resolve({state:"ok",view:{...view,lastSeenAt:now-3600000}}) : read(url),now)).find(r=>r.provider === "almaviva");
  const partial = {...stale,category_statuses:stale.categoryStatuses};
  assert.equal(vmsUpdate(partial,[],now,premium),null);
  assert.equal(vmsUpdate(partial,[],now,standard).added.length,2);
});
