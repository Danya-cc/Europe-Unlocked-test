import test from "node:test";
import assert from "node:assert/strict";
import { vmsCard } from "../../../../supabase/functions/dates-bot/vms-delivery.mjs";

const observed = new Date("2026-12-02T13:05:00Z");

test("one date without hours has a weekday, source time and one official button", () => {
  const card = vmsCard([{date:"2026-12-09", time:""}], observed);
  assert.match(card.text, /9 декабря, среда/);
  assert.match(card.text, /Часы приёма пока не указаны/);
  assert.doesNotMatch(card.text, /Другие даты/);
  assert.match(card.text, /По данным Leaf Visa на 2 декабря, 16:05 мск/);
  assert.deepEqual(card.reply_markup.inline_keyboard.flat(), [
    {text:"Открыть запись в VMS", url:"https://italyvms.com/autoform/"}
  ]);
});

test("only the earliest day lists hours, other dates are grouped by month and year", () => {
  const {text} = vmsCard([
    {date:"2027-01-19",time:"14:00"}, {date:"2026-12-29",time:"11:30"},
    {date:"2026-12-28",time:"11:00"}, {date:"2026-12-28",time:"10:30"},
    {date:"2026-12-30",time:"13:30"}
  ], observed);
  assert.match(text, /28 декабря, понедельник<\/b>\n10:30 · 11:00/);
  assert.match(text, /Другие даты в декабре<\/b>\n29 декабря · вторник\n30 декабря · среда/);
  assert.match(text, /Другие даты в январе 2027<\/b>\n19 января · вторник/);
  assert.doesNotMatch(text, /14:00|11:30|13:30/);
  assert.match(text, /Время московское/);
});
