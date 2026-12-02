import test from "node:test";
import assert from "node:assert/strict";
import { collectMoscow } from "../../../../supabase/functions/dates-bot/leaf.mjs";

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
