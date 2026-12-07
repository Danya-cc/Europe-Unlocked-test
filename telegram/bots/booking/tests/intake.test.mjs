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
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261207125056_france_visa_options.sql', import.meta.url), 'utf8'));
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261207133109_applicant_profile_handoff.sql', import.meta.url), 'utf8'));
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
    const categories = await reply(selection);
    assert.deepEqual(categories.reply_markup.keyboard.slice(0,2).flat(), ['Краткосрочная виза','Национальная виза']);
    const options = await reply('Краткосрочная виза');
    assert.equal(options.reply_markup.keyboard.length - 1,9);
    assert.match((await reply('Prime Time · прочие краткосрочные визы')).text,/из списка/);
    await reply('Другие краткосрочные визы');
    for (const text of ['01.05.2090','02.05.2090','Любое время','1']) await reply(text);
    const status = await reply('/status');
    const expected = selection === 'Все города' ? cityRows.flat() : ['Омск','Уфа'];
    assert.ok(status.text.includes(expected.join(', ')));
    assert.match(status.text,/Краткосрочная виза · Другие краткосрочные визы/);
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
  const moscow = await send(owner,4,'Краткосрочная виза');
  assert.equal(moscow.reply_markup.keyboard.length - 1,11);
  await send(owner,5,'Члены семьи граждан Франции / ЕС');
  assert.match((await send(owner,6,'31.02.2090')).text,/дат/iu);
  await send(owner,7,'01.05.2090');
  assert.match((await send(owner,8,'30.04.2090')).text,/раньше/);
  await send(owner,9,'10.05.2090');
  await send(owner,10,'09:30-16:00');
  const [saved, duplicate] = await Promise.all([send(owner,11,'2'),send(owner,11,'2')]);
  assert.deepEqual(duplicate,saved);
  assert.match(saved.text,/сохранена/);
  assert.match(saved.text,/09:30/);
  await markDelivered(sql,owner,11);
  assert.equal(await send(owner,11,'2'),null);
  const [{n}]=await sql`select count(*)::int as n from booking_intake.requests where owner_id = ${owner}`;
  assert.equal(n,1);
  assert.match((await send(owner,12,'Мои заявки')).text,/VFS Global · Москва/);
  assert.match((await send(202,13,'Мои заявки')).text,/пока нет/);
  assert.equal(await handleUpdate(sql,{...message(owner,14,'/start'),chat:{type:'group',id:-100}},14),null);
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

test('city-specific options and official national selection in a resumed draft', async () => {
  const sendNext = (uid) => { let id=0; return text => send(uid, ++id, text); };
  const spb = sendNext(810);
  await spb('/new');
  await spb('Санкт-Петербург');
  const offered = (await spb('Краткосрочная виза')).reply_markup.keyboard.flat();
  assert.ok(offered.includes('Prime Time · прочие краткосрочные визы'));
  assert.ok(!offered.includes('Члены семьи граждан Франции / ЕС'));

  const uid=811;
  await sql`insert into booking_intake.dialogs(owner_id,draft) values (${uid},
    ${sql.json({step:'people',cities:['omsk'],first:'2090-05-02',last:'2090-05-10',start:'11:00',end:'14:00'})})`;
  const reply = sendNext(uid);
  assert.match((await reply('2')).text,/категорию визы/);
  const national = await reply('Национальная виза');
  assert.equal(national.reply_markup.keyboard.length - 1,10);
  assert.match((await reply('Другие краткосрочные визы')).text,/из списка/);
  await reply('Обучение в вузе');
  assert.match((await reply('2')).text,/Национальная виза · Обучение в вузе/);
  const [record] = await sql`select r.people, v.vfs_name from booking_intake.requests r
    join booking_intake.france_visa_options v on v.id=r.visa_option_id where owner_id=${uid}`;
  assert.equal(record.people,2);
  assert.match(record.vfs_name,/Долгосрочная виза для обучения/);
});
