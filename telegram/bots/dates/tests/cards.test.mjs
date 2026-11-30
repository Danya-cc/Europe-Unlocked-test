import test from "node:test";
import assert from "node:assert/strict";
import {normalize,renderCards,addedSlots,instant} from "../../../../supabase/functions/dates-bot/cards.mjs";
const stamp = instant("2026-11-30T06:42:00Z");
const first = {country:"FR",flag:"🇫🇷",destination:"во Францию",name:"Казань",location:"в Казани",
  operator:"Оператор",category:"Краткосрочная виза",url:"https://example.org/booking",
  slots:normalize([{date:"2026-12-08",startsAt:"2026-12-08T07:00:00Z",places:1}],"Europe/Moscow")};
test("local appointment time, Moscow check time and booking button",()=>{
  const [card] = renderCards([first],stamp);
  assert.match(card.text,/в Казани/);
  assert.match(card.text,/8 декабря 2026 в 10:00 · 1 место/);
  assert.match(card.text,/09:42 мск/);
  assert.equal(card.reply_markup.inline_keyboard[0][0].url,first.url);
  assert.equal(normalize([{date:"2026-12-08",startsAt:"2026-12-08T07:00:00Z"}],"Asia/Novosibirsk")[0].time,"14:00");
});
test("multiple cities, only new dates, separate categories and destinations",()=>{
  const known = normalize([{date:"2026-12-01"}],"Europe/Moscow");
  const fresh = normalize([{date:"2026-12-01"},{date:"2026-12-14"}],"Europe/Moscow");
  const next = {...first,name:"Москва",location:"в Москве",slots:addedSlots(fresh,known)};
  const [both] = renderCards([first,next],stamp);
  assert.match(both.text,/двух городах/); assert.match(both.text,/Москва<\/b>\n14 декабря 2026/);
  assert.doesNotMatch(both.text,/1 декабря/);
  assert.deepEqual(renderCards([{...next,slots:addedSlots(fresh,fresh)}],stamp),[]);
  for (const split of [{category:"Premium"},{url:"https://example.org/other"},{country:"IT",destination:"в Италию",flag:"🇮🇹"}])
    assert.equal(renderCards([first,{...next,...split}],stamp).length,2);
});
