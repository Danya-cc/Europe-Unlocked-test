import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { applicantStorage } from '../applicant/api.mjs';
import { temporaryPostgres } from './store-postgres.mjs';
import { handleUpdate, markDelivered } from '../../../../supabase/functions/booking-telegram/flow.mjs';

let cluster, sql;
before(async () => {
  cluster = await temporaryPostgres();
  sql = cluster.sql;
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261201123822_booking_telegram_intake.sql', import.meta.url), 'utf8'));
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261204133155_intake_routes.sql', import.meta.url), 'utf8'));
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261206193341_expand_french_intake_cities.sql', import.meta.url), 'utf8'));
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261207125056_france_visa_options.sql', import.meta.url), 'utf8'));
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261207133109_applicant_profile_handoff.sql', import.meta.url), 'utf8'));
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261207150330_applicant_chat_drafts.sql', import.meta.url), 'utf8'));
});
after(async () => { await cluster?.close(); });

const message = (owner, id, text) => ({ message_id:id, from:{ id:owner }, chat:{ type:'private', id:owner }, text });
const send = (owner,id,text) => handleUpdate(sql,message(owner,id,text),id);
const profileConfig = {testOnly:true,encryptionKey:randomBytes(32).toString('base64')};
test('only the owner can request a fresh, single-use local login from Telegram', async () => {
  await sql.unsafe('create schema vfs_owner_auth; create role booking_vfs_owner_login; create role service_role');
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261208110630_telegram_vfs_login_command.sql', import.meta.url), 'utf8'));
  await sql.unsafe(readFileSync(new URL('../../../../supabase/migrations/20261208111647_recover_vfs_login_connection.sql', import.meta.url), 'utf8'));
  const owner = 75001;
  await sql`update vfs_owner_auth.login_command set owner_id=${owner}`;
  const now = Math.floor(Date.now()/1000);
  const command = (uid, id, text, date=now) => handleUpdate(sql, {...message(uid,id,text), date}, id);
  assert.match((await command(owner+1,1,'/vfs_login')).text,/владельцу/);
  assert.match((await command(owner,1,'/vfs_login',now-180)).text,/устарела/);
  const claim = async () => (await sql`select vfs_owner_auth.claim_login() as id`)[0].id;
  assert.equal(await claim(), null);
  const queued = await command(owner,2,'/vfs_login');
  assert.match(queued.text,/принята/);
  assert.deepEqual(await command(owner,2,'/vfs_login'),queued);
  const token = '5ee3ca9d-d44f-44cb-8b91-e91cad96e274';
  const recover = async id => (await sql`select vfs_owner_auth.claim_login(${id}::uuid) as id`)[0].id;
  assert.equal(Number(await recover(token)),2);
  assert.equal(Number(await recover(token)),2);
  assert.equal(await recover('03f2ba78-4743-4b47-b192-162c4e11965f'),null);
  assert.match((await command(owner,3,'/vfs_login')).text,/Запускаю Microsoft Edge/);
  assert.equal(await claim(),null);
  await sql`select vfs_owner_auth.finish_login(2,true)`;
  assert.equal(await recover(token),null);
  assert.match((await command(owner,4,'/vfs_status')).text,/Команда запуска Edge выполнена/);
});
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

test('private chat collects and resumes two test applicants, validates each reply and keeps drafts encrypted', async () => {
  const owner=904, other=905;
  let id=0;
  const deliver=(n,text)=>handleUpdate(sql,message(owner,n,text),n,profileConfig);
  const reply=text=>deliver(++id,text);
  let intro;
  for (const text of ['/new','Омск','Краткосрочная виза','Другие краткосрочные визы','01.02.2090','02.02.2090','Любое время','2']) intro=await reply(text);
  assert.match(intro.text,/Тестовая анкета/);
  assert.doesNotMatch(JSON.stringify(intro),/web_app|https:/);
  const requestId=intro.text.match(/№(\d+)/)[1];
  const resume='Заполнить анкету №'+requestId;
  const consent='Согласен на тестовую анкету';
  assert.match((await reply('UNSOLICITED')).text,/Разрешаете/);
  assert.match((await reply(consent)).text,/Введите имя/);
  assert.match((await reply('ИМЯ')).text,/Проверьте поле/);
  const accepted=await reply('FICTIVE');
  assert.deepEqual(await deliver(id,'FICTIVE'),accepted);
  assert.match((await reply('/start')).text,/Введите фамилию/);
  assert.ok((await reply('/status')).reply_markup.keyboard.flat().includes(resume));
  assert.match((await reply(resume)).text,/Введите фамилию/);
  assert.match((await handleUpdate(sql,message(other,1,resume),1,profileConfig)).text,/недоступна/);
  await reply('EXAMPLE');
  assert.match((await reply('Назад')).text,/фамилию/);
  await reply('EXAMPLE');
  await reply('Женский');
  assert.match((await reply('31.02.2000')).text,/Проверьте поле/);
  await reply('19.02.2000');
  await reply('Россия');
  assert.match((await reply('12345')).text,/Проверьте поле/);
  await reply('01 1234567');
  assert.match((await reply('01.01.2001')).text,/Проверьте поле/);
  await reply('01/01/2090');
  assert.match((await reply('нет')).text,/Проверьте поле/);
  await reply('+7 (999) 000-00-00');
  const [draft]=await sql`select encrypted_data from applicant_intake.chat_drafts where request_id=${requestId}`;
  const [journal]=await sql`select d.draft::text, (select string_agg(response::text,'') from booking_intake.replies where owner_id=d.owner_id) as replies
    from booking_intake.dialogs d where owner_id=${owner}`;
  assert.doesNotMatch(JSON.stringify(journal)+draft.encrypted_data.toString('utf8'),/FICTIVE|EXAMPLE|011234567|9990000000|UNSOLICITED/);
  await reply('/new');
  await reply('/cancel');
  assert.match((await reply(resume)).text,/почту/);
  assert.match((await reply('bad email')).text,/Проверьте поле/);
  const next=await reply('test-only@example.com');
  assert.match(next.text,/Заявитель 2 из 2/);
  assert.deepEqual(await deliver(id,'test-only@example.com'),next);
  assert.match((await reply('IGNORED')).text,/Разрешаете/);
  await reply(consent);
  await reply('SECOND');
  await reply('/cancel');
  assert.match((await reply(resume)).text,/Разрешаете/);
  for (const text of [consent,'SECOND','EXAMPLE','Мужской','2000-02-19','Россия']) await reply(text);
  assert.match((await reply('011234567')).text,/уже указан/);
  for (const text of ['011234568','01.01.2090','+79990000001']) await reply(text);
  const done=await reply('test-two@example.com');
  assert.deepEqual(await deliver(id,'test-two@example.com'),done);
  assert.match(done.text,/Заполнено 2 из 2/);
  assert.match((await reply('/status')).text,/Тестовые анкеты готовы/);
  const store=applicantStorage(sql,profileConfig.encryptionKey);
  await assert.rejects(store.readReadyRequest(requestId),{status:409});
  const ready=await store.readReadyRequest(requestId,{testOnly:true});
  assert.deepEqual(ready.applicants.map(p=>p.passport),['011234567','011234568']);
  assert.equal(ready.applicants[0].email,'test-only@example.com');
  assert.equal(ready.applicants[0].phoneCountryCode,'7');
  assert.equal(ready.applicants[1].firstName,'SECOND');
  assert.equal((await sql`select 1 from applicant_intake.chat_drafts where request_id=${requestId}`).length,0);
});

test('pilot is limited to one owner application and uses its own key', async () => {
  await sql.unsafe('create schema vault; create table vault.decrypted_secrets (name text, decrypted_secret text); create table booking_intake.vfs_pilot (singleton boolean default true primary key, owner_id bigint, request_id bigint, playwright_enabled boolean not null default true, playwright_changed_at timestamptz)');
  const pilotOwner = 887706;
  const pilotKey = randomBytes(32).toString('base64');
  await sql`insert into vault.decrypted_secrets values ('vfs_pilot_profile_key',${pilotKey})`;
  await sql`insert into booking_intake.vfs_pilot (owner_id) values (${pilotOwner})`;
  const config = {...profileConfig, pilotEnabled:true};
  let id=0;
  const next=(owner,text)=>handleUpdate(sql,{...message(owner,++id,text),date:Math.floor(Date.now()/1000)},id,config);
  assert.match((await next(pilotOwner+1,'/vfs_pilot')).text,/доступна владельцу/);
  assert.match((await next(pilotOwner+1,'/vfs_playwright off')).text,/владельцу/);
  assert.match((await next(pilotOwner,'/vfs_playwright off')).text,/отключён/);
  assert.equal((await sql`select playwright_enabled from booking_intake.vfs_pilot`)[0].playwright_enabled,false);
  await sql`update vfs_owner_auth.login_command set owner_id=${pilotOwner} where singleton`;
  assert.match((await next(pilotOwner,'/vfs_prepare 123')).text,/Нет готовой пробной заявки/);
  assert.match((await next(pilotOwner,'/vfs_playwright on')).text,/включён/);
  assert.equal((await sql`select playwright_enabled from booking_intake.vfs_pilot`)[0].playwright_enabled,true);
  assert.match((await next(pilotOwner,'/vfs_prepare 123')).text,/откройте \/vfs_pilot/);
  let requestId;
  for (const text of ['/vfs_pilot','Пермь','Краткосрочная виза','Другие краткосрочные визы',
    '01.05.2088','04.05.2088','Любое время','1','Согласен на сохранение','TEST','PERSON',
    'Женский','01.02.2000','Россия','012345676','01.01.2090','+79990000000','pilot@example.invalid']) {
    const reply = await next(pilotOwner,text);
    requestId ??= reply.text.match(/№(\d+)/)?.[1];
  }
  assert.ok(requestId);
  assert.equal((await applicantStorage(sql,pilotKey).readReadyRequest(requestId)).applicants.length,1);
  await assert.rejects(applicantStorage(sql,profileConfig.encryptionKey).readReadyRequest(requestId));
  assert.match((await next(pilotOwner,'/vfs_playwright off')).text,/отключён/);
  assert.match((await next(pilotOwner,'/vfs_prepare '+requestId)).text,/откроется обычный Microsoft Edge/);
  assert.equal((await sql`select state from vfs_owner_auth.login_command where singleton`)[0].state,'pending');
  assert.match((await next(pilotOwner,'/vfs_prepare')).text,/ожидает подключения компьютера/);
  assert.match((await next(pilotOwner,'/vfs_pilot')).text,/Все анкеты заявки/);
  for (const text of ['/new','Пермь','Краткосрочная виза','Другие краткосрочные визы',
    '01.05.2088','04.05.2088','Любое время']) await next(pilotOwner,text);
  assert.match((await next(pilotOwner,'1')).text,/Тестовая анкета/);
});
