import assert from "node:assert/strict";
import test from "node:test";
import { collectMoscow } from "../../../../supabase/functions/dates-bot/leaf.mjs";
import { franceCategory, matchingPost, radarPosts } from "../../../../supabase/functions/dates-bot/france-audit.mjs";
import { franceRoutes, vmsUpdate, vmsCard } from "../../../../supabase/functions/dates-bot/vms-delivery.mjs";

test("Moscow short-stay and Prime Time drafts remain separate when long stay is also open", async () => {
  const now = Date.parse("2026-12-02T10:00:00Z");
  const short = "All kind of other short stay visas";
  const names = ["🌍 " + short, "🌍 PRIME TIME (66 euros ) Short Stay " + short, "🌍 All kind of other long stay visas"];
  const rows = names.map((category,i)=>({category,providerName:"VFS Global",city:"Москва",phase:"live",
    uuid:"fc8f1cb4-5c85-4e3a-a53e-7530928530b" + i}));
  const read = async url => {
    if (url.includes("/slot_drop/")) {
      const r = rows.find(row=>url.endsWith(row.uuid));
      assert.notEqual(r.category,names[2]);
      return {state:"ok",view:{provider:"vfs",uuid:r.uuid,phase:"live",endedAt:null,lastSeenAt:now,
        direction:{mission:"fra",city:r.city,category:r.category},
        days:[{date:"2026-12-08",times:[],available:true,lastSeen:now}]}};
    }
    const france = url.includes("franciya");
    return {state:"ok",missionCode:france?"fra":"ita",city:{slug:"moskva"},summary:{rows:france?rows:[]}};
  };
  const [result] = await collectMoscow(read,now);
  assert.deepEqual(result.categoryStatuses,{standard:"draft",prime_time:"draft"});
  assert.deepEqual(result.drafts.map(d=>franceCategory(d.category)),["standard","prime_time"]);
  const preview = {...result,category_statuses:result.categoryStatuses};
  for (const route of franceRoutes) {
    const update = vmsUpdate(preview,[],now,route);
    assert.equal(update.added.length,1);
    assert.deepEqual(vmsUpdate(preview,update.current,now,route).added,[]);
    assert.equal(vmsUpdate({...preview,drafts:preview.drafts.filter(d=>franceCategory(d.category)!==route.category)},[],now,route),null);
    const card = vmsCard(update.current,update.observed,route);
    assert.match(card.text,/Франция · Москва/);
    assert.ok(card.text.includes(route.label));
    assert.match(card.text,/Часы приёма пока не указаны/);
    assert.deepEqual(card.reply_markup.inline_keyboard.flat(),[{text:"Открыть запись в VFS",url:route.booking}]);
  }
  const [expired] = await collectMoscow(read,now+300001);
  assert.deepEqual(expired.categoryStatuses,{standard:"stale",prime_time:"stale"});
});

test("comparison requires matching city, category, complete date list and close timestamps", () => {
  const html = '<div data-post="vfsradar/54055"><div class="tgme_widget_message_text js-message_text">Новые места в Москве!<br>Тип: PRIME TIME (65 euros ) Short Stay All kind of other short stay visas<br>Даты: 08/12/2026 14/12/2026</div><time datetime="2026-12-02T10:00:01+00:00">';
  const posts = radarPosts(html);
  const sample = {category:"prime_time",dates:["2026-12-08","2026-12-14"], observed_at:"2026-12-02T09:56:05Z",checked_at:"2026-12-02T10:00:00Z"};
  assert.equal(matchingPost(sample,posts).id,"54055");
  assert.equal(matchingPost({...sample,category:"standard"},posts),undefined);
  assert.equal(matchingPost({...sample,dates:["2026-12-08"]},posts),undefined);
  assert.equal(matchingPost({...sample,checked_at:"2026-12-02T10:30:00Z"},posts),undefined);
  assert.equal(radarPosts(html.replace("Москве","Казани")).length,0);
});
