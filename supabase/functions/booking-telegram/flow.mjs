import { playwrightCommand } from './playwright-command.mjs';
import { prepareCommand } from './prepare-command.mjs';
import { vfsCommand } from './vfs-commands.mjs';
import { routes } from './launch.mjs';
import { answer, chatProfile } from '../../../telegram/bots/booking/applicant/chat.mjs';

import { cities } from './cities.mjs';
const visaCategories = ['Краткосрочная виза', 'Национальная виза'];
const cityCodes = Object.keys(cities);
const cityKeyboard = [];
for (let i = 0; i < cityCodes.length; i += 2) {
  cityKeyboard.push(cityCodes.slice(i, i + 2).map(code => cities[code].name));
}
cityKeyboard.push(['Все города']);
const home = [['Новая заявка', 'Мои заявки']];
const cancel = ['Отменить черновик'];
function prompt(draft, error = '', options = []) {
  const lead = error ? error + '\n\n' : '';
  const questions = {
    city: 'Франция · VFS Global. В каком городе вам удобно подать документы? Выберите кнопку или напишите несколько городов через запятую.',
    category: 'Какую визу во Францию вы оформляете?',
    subcategory: draft.category + '. Выберите подкатегорию для цели поездки.' +
      (draft.cities?.length > 1 ? ' Показаны варианты, доступные во всех выбранных городах.' : ''),
    from: 'С какой даты вам удобно прийти? Введите дату в формате ДД.ММ.ГГГГ.',
    to: 'До какой даты включительно вам удобно прийти? Введите ДД.ММ.ГГГГ.',
    hours: 'В какие часы вы можете прийти? Укажите диапазон, например 09:30-16:00. Время местное для каждого города.',
    people: 'Сколько человек должны попасть на один приём? Затем заполните отдельную анкету на каждого.',
  };
  const choices = {city:cityKeyboard, category:visaCategories.map(name => [name]), subcategory:options.map(option => [option.button_label]), hours:[['Любое время']], people:[['1','2','3','4']]};
  return answer(lead + questions[draft.step], [...(choices[draft.step] || []),cancel]);
}
function parseDate(text) {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
  if (!match) return null;
  const iso = match[3] + '-' + match[2] + '-' + match[1];
  const date = new Date(iso + 'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === iso ? iso : null;
}
function today(zone) {
  const parts = new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:zone}).formatToParts(new Date());
  const value = type => parts.find(part => part.type === type).value;
  return value('year') + '-' + value('month') + '-' + value('day');
}
const readableDate = iso => iso.split('-').reverse().join('.');
function bookingProgress(row) {
  if (!row.category) return 'Для оформления создайте новую заявку с категорией через /new.';
  if (!row.profiles_ready_at) return 'Заполнено анкет: ' + (row.profiles_saved || 0) + ' из ' + row.people + '.';
  if (row.profiles_test_only) return 'Тестовые анкеты готовы. Визит в VFS не оформлен.';
  if (row.has_document) return row.booking_status === 'delivered'
    ? 'Запись подтверждена VFS. Документ отправлен в этот чат.' : 'Запись подтверждена VFS. Документ сохранён.';
  if (row.booking_status === 'attempting') return 'Подходящее время найдено. Готовим итоговую страницу VFS.';
  if (row.booking_status === 'needs_action') {
    const visit = row.slot_day && cities[row.slot_city] ? cities[row.slot_city].name + ', ' + readableDate(row.slot_day) + ' в ' + row.slot_time + ' по местному времени. ' : '';
    if (row.review_by_operator) return 'Форма готова к проверке владельцем кабинета VFS. ' + visit + 'Визит ожидает ручного подтверждения.';
    return 'Заявка ждёт вашего нажатия. ' + visit + 'Проверьте данные и сборы на итоговой странице VFS. Последнюю кнопку нажимаете вы.';
  }
  if (row.booking_status === 'uncertain') return 'Нужно сверить результат с VFS. Повторная отправка приостановлена.';
  if (row.booking_status === 'searching') return 'Идёт подбор подходящего времени. Визит ещё не подтверждён.';
  if (row.booking_status === 'expired') return 'Период поиска завершён.';
  return 'Анкеты готовы к оформлению. Визит ещё не подтверждён.';
}
function summary(id, row, compact = false) {
  const centres = compact && row.cities.length > 2 ? row.cities.slice(0,2).map(code=>cities[code].name).join(', ') + ' и ещё ' + (row.cities.length-2) : row.cities.map(code=>cities[code].name).join(', ');
  return 'Заявка №' + id + ' · ' + routes[row.route || 'fr_vfs'] + ' · ' + centres + '\n' +
    (row.category ? row.category + ' · ' + row.button_label : 'Категория визы не указана') + '\n' +
    readableDate(row.first) + ' — ' + readableDate(row.last) + ', ' + row.start + '–' + row.end + '\nЧеловек: ' + row.people + '\n' + bookingProgress(row);
}

async function conversation(tx, owner, text, draft, config) {
  async function pilotRequest(id) {
    if (!config?.pilotEnabled) return false;
    const [row] = await tx`select 1 from booking_intake.vfs_pilot
      where singleton and owner_id=${owner} and request_id=${id}`;
    return Boolean(row);
  }
  async function profile(id, ...args) {
    if (!await pilotRequest(id)) return chatProfile(tx,owner,id,config,...args);
    const [key] = await tx`select decrypted_secret from vault.decrypted_secrets where name='vfs_pilot_profile_key'`;
    if (!key?.decrypted_secret) throw new Error('Pilot profile key missing');
    return chatProfile(tx,owner,id,{...config,testOnly:false,encryptionKey:key.decrypted_secret},...args);
  }
  function availableOptions(current) {
    return tx`select id, vfs_name, button_label from booking_intake.france_visa_options
      where category=${current.category} and centres @> ${tx.array(current.cities)}::text[] order by id`;
  }
  async function showPrompt(current, error = '') {
    const options = current.step === 'subcategory' ? await availableOptions(current) : [];
    return prompt(current, error, options);
  }
  async function saveDraft(next) {
    await tx`update booking_intake.dialogs set draft=${next ? tx.json(next) : null} where owner_id=${owner}`;
    return next ? showPrompt(next) : answer('Черновик отменён.');
  }
  const newDraft = {step:'city',route:'fr_vfs'};
  const obsolete = draft && (['country','region'].includes(draft.step) || (draft.route && draft.route !== 'fr_vfs'));
  if (obsolete) {
    await tx`update booking_intake.dialogs set draft=${null} where owner_id=${owner}`;
    draft = null;
    if (!['/status','Мои заявки','/cancel',cancel[0]].includes(text)) {
      return saveDraft(newDraft);
    }
  }
  // Keep dates and hours already entered in drafts started before the visa menu.
  if (draft && ['from','to','hours','people'].includes(draft.step) && !draft.visaOptionId) {
    draft = {...draft, resumeStep:draft.step, step:'category'};
    await tx`update booking_intake.dialogs set draft=${tx.json(draft)} where owner_id=${owner}`;
  }
  if (/^\/start(?:@europe_unlocked_test_bot)?(?:\s|$)/i.test(text)) {
    if (draft?.step === 'profile') return profile(draft.requestId,'resume');
    return draft ? showPrompt(draft,'Продолжим незавершённую заявку.') :
      answer('Europe Unlocked · Виза во Францию\nВыберите удобные даты, затем заполните анкету каждого заявителя здесь, в личном чате.' +
        (config?.testOnly !== false ? '\nТестовый режим. Используйте только вымышленные данные.' : ''));
  }
  if (text === 'Мои заявки' || text === '/status') {
    const rows = await tx`select r.id,cities,route,v.category,v.button_label,date_from::text as first,date_to::text as last,
      to_char(time_from,'HH24:MI') as start,to_char(time_to,'HH24:MI') as "end",people,profiles_saved,profiles_ready_at,profiles_test_only
      from booking_intake.requests r left join booking_intake.france_visa_options v on v.id=r.visa_option_id
      where owner_id=${owner} and route='fr_vfs' order by r.id desc limit 10`;
    const ready = rows.filter(row => row.profiles_ready_at && !row.profiles_test_only);
    if (ready.length && (await tx`select to_regclass('booking_private.applications') is not null as installed`)[0].installed) {
      const states = await tx`select r.id, a.status as booking_status, a.document is not null as has_document,
        (to_jsonb(r)->>'review_by_operator')::boolean as review_by_operator
        from booking_intake.requests r join booking_private.applications a
          on a.owner_id='fr-intake:' || r.id::text and a.request_key='fr_vfs'
        where r.owner_id=${owner} and r.id=any(${tx.array(ready.map(row=>String(row.id)))}::bigint[])`;
      for (const row of ready) Object.assign(row, states.find(state => state.id === row.id));
      const waiting = ready.filter(row => row.booking_status === 'needs_action');
      if (waiting.length && (await tx`select to_regclass('booking_intake.france_slot_holds') is not null as installed`)[0].installed) {
        const visits = await tx`select h.request_id as id, h.city as slot_city, h.visit_date::text as slot_day,
          to_char(h.visit_time,'HH24:MI') as slot_time from booking_intake.france_slot_holds h
          join booking_intake.requests r on r.id=h.request_id where r.owner_id=${owner}
            and h.request_id=any(${tx.array(waiting.map(row=>String(row.id)))}::bigint[])`;
        for (const row of waiting) Object.assign(row, visits.find(visit => visit.id === row.id));
      }
    }
    let body = rows.length ? 'Последние заявки\n\n' + rows.map(row=>summary(row.id,row)).join('\n\n') : 'Сохранённых заявок пока нет.';
    if (body.length > 3700) body = 'Последние заявки\n\n' + rows.map(row=>summary(row.id,row,true)).join('\n\n');
    if (draft && draft.step !== 'profile') return showPrompt(draft,body);
    const resume = rows.filter(row=>row.category && !row.profiles_ready_at).map(row=>['Заполнить анкету №'+row.id]);
    if (resume.length) body += '\n\nВыберите заявку, чтобы продолжить с последнего вопроса.';
    return answer(body,[...resume,...home]);
  }
  if (text === cancel[0] || text === '/cancel') {
    if (draft?.step === 'profile') return profile(draft.requestId,'cancel');
    return draft ? saveDraft(null) : answer('Открытого черновика нет.');
  }
  if (config?.pilotEnabled && /^\/vfs_pilot(?:@Europe_Unlocked_test_bot)?$/i.test(text)) {
    const [pilot] = await tx`select request_id::text from booking_intake.vfs_pilot where singleton and owner_id=${owner}`;
    if (!pilot) return answer('Пробная заявка доступна владельцу.');
    if (pilot.request_id) return profile(pilot.request_id,'resume');
    if (draft && draft.step !== 'profile') {
      return showPrompt(draft,'Завершите выбор условий или отмените текущий черновик через /cancel.');
    }
    return saveDraft({...newDraft,pilot:true});
  }
  if (text === 'Новая заявка' || text === '/new') return draft && draft.step !== 'profile' ? showPrompt(draft) : saveDraft(newDraft);
  const chosen = /^Заполнить анкету №([1-9]\d{0,18})$/.exec(text);
  if (chosen) {
    if (draft && draft.step !== 'profile') return showPrompt(draft,'Сначала завершите выбор условий или отмените черновик через /cancel.');
    return profile(chosen[1],'resume');
  }
  if (draft?.step === 'profile') return profile(draft.requestId,'answer',text);
  if (!draft) return answer('Выберите «Новая заявка» или «Мои заявки».');
  switch (draft.step) {
    case 'city': {
      const codes = text === 'Все города' ? cityCodes : text.split(',').map(name=>
        cityCodes.find(code=>cities[code].name.toLowerCase() === name.trim().toLowerCase()));
      if (codes.includes(undefined)) return showPrompt(draft,'Выберите город из списка.');
      return saveDraft({...draft,step:'category',cities:[...new Set(codes)]});
    }
    case 'category': {
      if (!visaCategories.includes(text)) return showPrompt(draft,'Выберите категорию визы кнопкой.');
      return saveDraft({...draft,step:'subcategory',category:text});
    }
    case 'subcategory': {
      const options = await availableOptions(draft);
      const option = options.find(row => row.button_label === text || row.vfs_name === text);
      if (!option) return prompt(draft,'Выберите подкатегорию из списка.',options);
      const {resumeStep, ...selection} = draft;
      return saveDraft({...selection,step:resumeStep || 'from',visaOptionId:option.id,button_label:option.button_label});
    }
    case 'from': {
      const first = parseDate(text);
      if (!first || draft.cities.every(code=>first < today(cities[code].zone))) return showPrompt(draft,'Введите действительную дату, начиная с сегодняшнего дня.');
      return saveDraft({...draft,step:'to',first});
    }
    case 'to': {
      const last = parseDate(text);
      if (!last || last < draft.first) return showPrompt(draft,'Последняя дата не может быть раньше первой.');
      return saveDraft({...draft,step:'hours',last});
    }
    case 'hours': {
      const match = /^([01]\d:[0-5]\d|2[0-3]:[0-5]\d)\s*[-–—]\s*([01]\d:[0-5]\d|2[0-3]:[0-5]\d)$/.exec(text);
      if (text !== 'Любое время' && (!match || match[1] > match[2])) return showPrompt(draft,'Проверьте часы начала и окончания.');
      return saveDraft({...draft,step:'people',start:match?.[1] || '00:00',end:match?.[2] || '23:59'});
    }
    case 'people': {
      const people = Number(text);
      if (!/^\d+$/.test(text) || !Number.isSafeInteger(people) || people < 1 || people > 2147483647) return showPrompt(draft,'Введите положительное целое число.');
      if (draft.cities.every(code=>draft.last < today(cities[code].zone))) return saveDraft({...draft,step:'from'});
      if (draft.pilot) {
        const [pilot] = await tx`select 1 from booking_intake.vfs_pilot where singleton
          and owner_id=${owner} and request_id is null for update`;
        if (!pilot) return answer('Пробная заявка уже выбрана. Отправьте /vfs_pilot.');
        if (people !== 1) return showPrompt(draft,'Для пробной заявки укажите одного заявителя.');
      }
      const route = draft.route || 'fr_vfs';
      const [row] = await tx`insert into booking_intake.requests (owner_id,cities,date_from,date_to,time_from,time_to,people,route,visa_option_id)
        values (${owner},${tx.array(draft.cities)},${draft.first},${draft.last},${draft.start},${draft.end},${people},${route},${draft.visaOptionId}) returning id`;
      if (draft.pilot) await tx`update booking_intake.vfs_pilot set request_id=${row.id}
        where singleton and owner_id=${owner}`;
      const saved = {...draft,id:row.id,route,people};
      return profile(String(row.id),'resume','','Заявка сохранена.\n' + summary(row.id,saved));
    }
    default: throw new Error('Invalid intake state');
  }
}


export async function handleUpdate(sql, message, updateId, config) {
  if (message?.chat?.type !== 'private' || message.from?.is_bot || !Number.isSafeInteger(message.from?.id) ||
      message.from.id <= 0 || message.from.id !== message.chat.id || !Number.isSafeInteger(updateId) || updateId < 0 ||
      !Number.isSafeInteger(message.message_id) || message.message_id < 1 || typeof message.text !== 'string') return null;
  const owner = message.from.id;
  return sql.begin(async tx => {
    await tx`insert into booking_intake.dialogs (owner_id) values (${owner}) on conflict do nothing`;
    const [dialog] = await tx`select draft,last_message_id from booking_intake.dialogs where owner_id=${owner} for update`;
    const [prior] = await tx`select response from booking_intake.replies where owner_id=${owner} and update_id=${updateId}`;
    if (prior) {
      if (prior.response?.reply_markup?.inline_keyboard?.flat().some(button => button.web_app)) {
        return answer('Теперь анкету можно заполнить в чате. Выберите «Мои заявки».');
      }
      return prior.response;
    }
    if (Number(dialog.last_message_id) >= message.message_id) return null;
    const input = message.text.trim();
    const playwright = config?.pilotEnabled && /^\/vfs_playwright(?:@Europe_Unlocked_test_bot)?(?:\s+(\S+))?$/i.exec(input);
    const prepare = /^\/vfs_prepare(?:@Europe_Unlocked_test_bot)?(?:\s+([1-9]\d{0,14})(?:\s+([a-z_]+))?)?$/i.exec(input);
    const command = /^\/vfs_(login|status|monitor_start|monitor_status|monitor_stop)(?:@Europe_Unlocked_test_bot)?$/i.exec(input);
    let response;
    if (playwright) response = await playwrightCommand(tx, owner, playwright[1]?.toLowerCase(), message.date);
    else if (prepare) response = await prepareCommand(tx, owner, updateId, message.date, prepare[1], prepare[2], config);
    else if (command) response = await vfsCommand(tx, owner, updateId, command[1].toLowerCase(), message.date);
    else response = await conversation(tx,owner,input,dialog.draft,config);
    await tx`update booking_intake.dialogs set last_message_id=${message.message_id} where owner_id=${owner}`;
    await tx`insert into booking_intake.replies (owner_id,update_id,response) values (${owner},${updateId},${tx.json(response)})`;
    await tx`delete from booking_intake.replies where created_at < now() - interval '3 days'`;
    return response;
  });
}
export async function markDelivered(sql, owner, updateId) {
  await sql`update booking_intake.replies set response='null'::jsonb where owner_id=${owner} and update_id=${updateId}`;
}
