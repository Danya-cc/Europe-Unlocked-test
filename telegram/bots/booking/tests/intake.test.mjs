import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { temporaryPostgres } from './store-postgres.mjs';
import { handleUpdate, markDelivered } from '../../../../supabase/functions/booking-telegram/flow.mjs';

let cluster, sql;
before(async () => {
  cluster = await temporaryPostgres();
  sql = cluster.sql;
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261201000200_booking_intake.sql', import.meta.url), 'utf8'));
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261204000100_intake_routes.sql', import.meta.url), 'utf8'));
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261206193341_expand_french_intake_cities.sql', import.meta.url), 'utf8'));
});
after(async () => { await cluster?.close(); });

const message = (owner, id, text) => ({ message_id:id, from:{ id:owner }, chat:{ type:'private', id:owner }, text });
const send = (owner,id,text) => handleUpdate(sql,message(owner,id,text),id);
test('all French centres and a comma-separated selection survive saving and status', async () => {
  for (const [owner, selection] of [[710, 'Все города'], [711, 'Омск, Уфа']]) {
    let id = 0;
    const reply = text => send(owner, ++id, text);
    const menu = await reply('/new');
    const cityRows = menu.reply_markup.keyboard.slice(0,-2);
    assert.equal(new Set(cityRows.flat()).size,18);
    assert.ok(cityRows.every(row => row.length === 2));
    await reply(selection);
    for (const text of ['01.05.2090','02.05.2090','Любое время','1']) await reply(text);
    const status = await reply('/status');
    const expected = selection === 'Все города' ? cityRows.flat() : ['Омск','Уфа'];
    assert.ok(status.text.includes(expected.join(', ')));
  }
});
test('personal start and keyboard create a group, keep it private, and replay safely', async () => {
  const owner = 101;
  const start = await send(owner,1,'/start ref');
  assert.match(start.text,/Франци/);
  assert.ok(start.reply_markup.keyboard.flat().includes('Новая заявка'));
  const city = await send(owner,2,'Новая заявка');
  assert.ok(city.reply_markup.keyboard.flat().includes('Екатеринбург'));
  assert.doesNotMatch(JSON.stringify(city),/Германия|Италия/);
  await send(owner,3,'Москва');
  assert.match((await send(owner,4,'31.02.2090')).text,/дат/iu);
  await send(owner,5,'01.05.2090');
  assert.match((await send(owner,6,'30.04.2090')).text,/раньше/);
  await send(owner,7,'10.05.2090');
  await send(owner,8,'09:30-16:00');
  const [saved, duplicate] = await Promise.all([send(owner,9,'2'),send(owner,9,'2')]);
  assert.deepEqual(duplicate,saved);
  assert.match(saved.text,/сохранена/);
  assert.match(saved.text,/09:30/);
  await markDelivered(sql,owner,9);
  assert.equal(await send(owner,9,'2'),null);
  const [{n}]=await sql`select count(*)::int as n from booking_intake.requests where owner_id = ${owner}`;
  assert.equal(n,1);
  assert.match((await send(owner,10,'Мои заявки')).text,/VFS Global · Москва/);
  assert.match((await send(202,11,'Мои заявки')).text,/пока нет/);
  assert.equal(await handleUpdate(sql,{...message(owner,12,'/start'),chat:{type:'group',id:-100}},12),null);
});
test('draft can be cancelled; arbitrary input is not saved', async () => {
  await send(303,20,'Новая заявка');
  await send(303,21,'confidential text');
  const [row]=await sql`select draft from booking_intake.dialogs where owner_id=303`;
  assert.doesNotMatch(JSON.stringify(row),/confidential/);
  await send(303,22,'Отменить черновик');
  assert.match((await send(303,23,'Мои заявки')).text,/пока нет/);
  assert.equal(await send(303,19,'Новая заявка'),null);
});
