import test from "node:test";
import assert from "node:assert/strict";
import {prepareDelivery} from "../../../../supabase/functions/dates-bot/france-monitor.js";
import {parseFeed,groupPosts,renderGroup,readFeed} from "../../../../supabase/functions/dates-bot/france-feeds.js";

const stamp = Date.parse("2026-12-06T12:00:00Z");
const since = {vfsradar:stamp-1,vfschecker:stamp-1};
function post(channel,id,body,at=stamp) {
  return '<div data-post="' + channel + '/' + id + '"><div class="tgme_widget_message_text js-message_text">' +
    body.replaceAll("\n","<br/>") + '</div><time datetime="' + new Date(at).toISOString() + '"></time></div>';
}
const checker = "Казань\nAll kind of other short stay visas\n15:00: появились: 2026-12-08 (10:45), 2026-12-09";
const radar = "⚡️ Новые места в Казани&#33;\nТип: Short Stay All kind of other short stay visas\nДаты:\n- 08/12/2026\n- 10/12/2026";
function item(source,id,body,at=stamp) {return parseFeed(source,post(source,id,body,at)).posts[0];}

test("either feed alone can open the same Prime Time card",()=>{
  const a=item("vfschecker",7,checker.replace("All kind of other short stay visas","PRIME TIME"));
  const b=item("vfsradar",8,radar.replace("Тип: ","Тип: PRIME TIME (65 euros ) "));
  for(const [first,second] of [[a,b],[b,a]]) {
    const groups=[];
    groupPosts(groups,[first],since,stamp);
    assert.equal(groups[0].category,"prime_time");
    assert.equal(renderGroup(groups[0]).open,true);
    groupPosts(groups,[second],since,stamp+30000);
    assert.equal(groups.length,1);
    assert.equal(Object.keys(groups[0].posts).length,2);
  }
});

test("rejects unknown feeds, unsupported categories and unrelated headings",()=>{
  assert.throws(()=>parseFeed("unknown",""),/Unknown feed/);
  assert.equal(item("vfschecker",1,checker.replace("All kind of other short stay visas","Other destination")),undefined);
  assert.equal(item("vfsradar",2,radar.replace("Тип: ","Тип: Other destination ")),undefined);
  assert.equal(item("vfsradar",3,"Other destination — "+radar),undefined);
});

test("a removal cannot promote stale dates into a new alert",()=>{
  const partial=item("vfschecker",1,checker+"\nUPD(15:10): пропали: 2026-12-08");
  const group={city:"Казань",category:"standard",posts:{partial}};
  assert.equal(renderGroup(group,stamp+600000,true).open,false);
  assert.match(renderGroup(group,stamp+600000).body,/9 декабря/);
  group.posts.partial=item("vfschecker",1,checker+"\nUPD(15:10): появились: 2026-12-11");
  const alert=renderGroup(group,stamp+600000,true);
  assert.match(alert.body,/11 декабря/);
  assert.doesNotMatch(alert.body,/8 декабря|9 декабря/);
  assert.equal(renderGroup(group,stamp+901000,true).open,false);
});

test("a close only edits the original alert, never sends a new one, and stale data cannot reopen it",()=>{
  const card={city:"Казань",category:"standard",posts:{a:item("vfschecker",1,checker)}};
  const open=prepareDelivery(card,stamp);
  assert.equal(open.is_open,true);
  assert.equal(prepareDelivery(card,stamp+301000),null);
  card.posts.a=item("vfschecker",1,checker+"\nUPD(15:10): закончились...");
  assert.equal(prepareDelivery(card,stamp+600000),null);
  card.message_id=230;
  card.delivered_body=open.body;
  const close=prepareDelivery(card,stamp+600000);
  assert.equal(close.message_id,230);
  assert.equal(close.is_open,false);
  assert.doesNotMatch(close.body,/Ближайшая подача|Места на эти даты закончились/);
  card.delivered_body=close.body;
  assert.equal(prepareDelivery(card,stamp+610000),null);
  card.posts.a=item("vfschecker",1,checker+"\nUPD(15:10): закончились...\nUPD(15:11): 2026-12-08 (15:00)");
  assert.equal(prepareDelivery(card,stamp+660000).is_open,true);
  assert.equal(prepareDelivery(card,stamp+1000000),null);
});

test("filters yesterday and elapsed hours in the centre's time zone, keeping date-only notices",()=>{
  const sample=item("vfschecker",1,"Новосибирск\nPRIME TIME\n15:00: появились: 2026-12-05, 2026-12-06 (18:30, 19:15), 2026-12-07");
  const group={city:sample.city,category:sample.category,posts:{sample}};
  const card=renderGroup(group,stamp,true);
  assert.match(card.body,/19:15/);
  assert.match(card.body,/7 декабря/);
  assert.doesNotMatch(card.body,/5 декабря|18:30/);
  assert.equal(renderGroup(group,stamp+2*86400000).open,false);
});

test("combines simultaneous reports and concrete times in one card across polls",()=>{
  const groups = [];
  groupPosts(groups,[item("vfsradar",1,radar)],since,stamp);
  groupPosts(groups,[item("vfschecker",2,checker,stamp+1000)],since,stamp+2000);
  assert.equal(groups.length,1);
  const {body}=renderGroup(groups[0]);
  assert.match(body,/Казань/);
  assert.equal(body.match(/8 декабря/g).length,1);
  assert.match(body,/10:45/);
  assert.match(body,/10 декабря/);
  assert.match(body,/t.me\/vfschecker\/2/);
  assert.equal(groupPosts(groups,[item("vfsradar",1,radar)],since,stamp+2000).length,0);
});
test("edits remove dates even when radar had listed them, and handle reopening",()=>{
  const groups=[];
  const add = (update,time)=>groupPosts(groups,[item("vfschecker",2,checker+update)],since,stamp+time);
  groupPosts(groups,[item("vfsradar",1,radar.replace("10/12","09/12"))],since,stamp);
  add("\nUPD(15:01): пропали: 2026-12-09",60000);
  assert.doesNotMatch(renderGroup(groups[0]).body,/9 декабря/);
  const close="\nUPD(15:02): закончились...";
  add(close,120000);
  assert.equal(renderGroup(groups[0]).open,false);
  add(close+"\nUPD(15:03): 2026-12-08 (12:30)",180000);
  assert.match(renderGroup(groups[0]).body,/12:30/);
  assert.equal(groups.length,1);
});
test("regions, categories and later independent releases stay distinct, old posts never backfill",()=>{
  const groups=[];
  groupPosts(groups,[item("vfschecker",1,checker),item("vfschecker",2,checker.replace("Казань","Уфа")),
    item("vfschecker",3,checker.replace("All kind of other short stay visas","PRIME TIME"))],since,stamp);
  assert.equal(groups.length,3);
  groupPosts(groups,[item("vfsradar",6,radar,stamp+600000)],since,stamp+600000);
  assert.equal(groups.length,4);
  assert.equal(groupPosts([], [item("vfschecker",9,checker)],since,stamp+600000).length,0);
  assert.equal(groupPosts([], [item("vfschecker",9,checker)],{vfschecker:stamp+1},stamp).length,0);
  assert.equal(parseFeed("vfsradar",post("vfsradar",7,"Реклама")).posts.length,0);
});
test("a closure recorded only to the minute takes precedence over a simultaneous radar alert",()=>{
  const groups=[];
  const closed=item("vfschecker",2,checker+"\nUPD(15:00): закончились...");
  const opening=item("vfsradar",3,radar.replace("10/12","09/12"),stamp+8000);
  groupPosts(groups,[opening,closed],since,stamp+30000);
  assert.equal(groups.length,1);
  assert.equal(renderGroup(groups[0]).open,false);
  const stored = Object.fromEntries(Object.entries(closed).reverse());
  groups[0].posts["vfschecker/2"]=stored;
  assert.deepEqual(groupPosts(groups,[closed],since,stamp+30000),[]);
});
test("Europe Unlocked cards highlight the nearest appointment and retain later hours, sources and closure",()=>{
  const body = "Казань\nPRIME TIME\n15:00: появились:\n2026-12-08: 10:45\n2027-01-09: 12:15";
  const groups=[];
  groupPosts(groups,[item("vfschecker",7,body)],since,stamp);
  const open=renderGroup(groups[0]);
  assert.match(open.body,/<b>Франция · Казань<\/b>\nVFS Global · Краткосрочная виза · Prime Time/);
  assert.match(open.body,/<b>Ближайшая подача<\/b>\n<b>8 декабря, вторник<\/b>\n10:45/);
  assert.match(open.body,/<b>Другие даты в январе 2027<\/b>\n9 января · суббота · 12:15/);
  assert.match(open.body,/<a href="https:\/\/t.me\/vfschecker\/7">VFS Checker<\/a> на 6 декабря, 15:00 мск/);
  assert.match(open.body,/<i>Europe Unlocked · Свободные даты<\/i>$/);
  groupPosts(groups,[item("vfschecker",7,body+"\nUPD(15:02): закончились...")],since,stamp+120000);
  const closed=renderGroup(groups[0]);
  assert.equal(closed.open,false);
  assert.match(closed.body,/Казань · Запись закрыта/);
  assert.match(closed.body,/8 декабря, 9 января/);
  assert.doesNotMatch(closed.body,/Ближайшая подача|10:45|12:15/);
});
test("an unusually long calendar fits Telegram with valid markup and literal external labels",()=>{
  const p=item("vfschecker",8,checker);
  p.slots={};
  for(let i=0;i<300;i++) {
    const day=new Date(stamp+i*86400000).toISOString().slice(0,10);
    p.slots[day]=["09:00","10:15","11:30","12:00"];
  }
  p.seen=Object.keys(p.slots);
  const {body}=renderGroup({city:p.city,category:"type <X> & Y",posts:{p}});
  assert.ok(body.length<=4096);
  assert.match(body,/type &lt;X&gt; &amp; Y/);
  assert.match(body,/Ещё дат:/);
  assert.equal(body.match(/<b>/g).length,body.match(/<\/b>/g).length);
  assert.match(body,/<\/i>$/);
});
test("reads a paged burst and changes across Moscow midnight",async()=>{
  const before=Date.parse("2026-12-06T20:59:00Z");
  const p=item("vfschecker",9,checker.replace("15:00","23:59")+"\nUPD(00:01): закончились...",before);
  assert.equal(p.at,before+120000);
  const seen=[];
  const result=await readFeed("vfsradar",1,stamp,async url=>{
    seen.push(url);
    return new Response(url.includes("?") ? post("vfsradar",1,radar,stamp-3600000) : post("vfsradar",3,radar));
  });
  assert.equal(seen.length,2);
  assert.equal(result.last,3);
  assert.equal(result.posts.length,2);
});
