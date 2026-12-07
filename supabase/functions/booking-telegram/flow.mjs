import { formButton, routes } from './launch.mjs';

const cities = {
  moscow: { name: 'Москва', zone: 'Europe/Moscow' },
  spb: { name: 'Санкт-Петербург', zone: 'Europe/Moscow' },
  ekb: { name: 'Екатеринбург', zone: 'Asia/Yekaterinburg' },
  vladivostok: { name: 'Владивосток', zone: 'Asia/Vladivostok' },
  irkutsk: { name: 'Иркутск', zone: 'Asia/Irkutsk' },
  kazan: { name: 'Казань', zone: 'Europe/Moscow' },
  kaliningrad: { name: 'Калининград', zone: 'Europe/Kaliningrad' },
  krasnodar: { name: 'Краснодар', zone: 'Europe/Moscow' },
  krasnoyarsk: { name: 'Красноярск', zone: 'Asia/Krasnoyarsk' },
  nizhny_novgorod: { name: 'Нижний Новгород', zone: 'Europe/Moscow' },
  novosibirsk: { name: 'Новосибирск', zone: 'Asia/Novosibirsk' },
  omsk: { name: 'Омск', zone: 'Asia/Omsk' },
  perm: { name: 'Пермь', zone: 'Asia/Yekaterinburg' },
  rostov_on_don: { name: 'Ростов-на-Дону', zone: 'Europe/Moscow' },
  samara: { name: 'Самара', zone: 'Europe/Samara' },
  saratov: { name: 'Саратов', zone: 'Europe/Saratov' },
  ufa: { name: 'Уфа', zone: 'Asia/Yekaterinburg' },
  khabarovsk: { name: 'Хабаровск', zone: 'Asia/Vladivostok' },
};
const visaCategories = ['Краткосрочная виза', 'Национальная виза'];
const cityCodes = Object.keys(cities);
const cityKeyboard = [];
for (let i = 0; i < cityCodes.length; i += 2) {
  cityKeyboard.push(cityCodes.slice(i, i + 2).map(code => cities[code].name));
}
cityKeyboard.push(['Все города']);
const home = [['Новая заявка', 'Мои заявки']];
const cancel = ['Отменить черновик'];
const savingStatus = 'Заявка ожидает подключения календаря визового центра. Записи на приём пока нет.';
function withForms(result, config, owner, rows) {
  const buttons = rows.map(row => formButton(config,owner,row)).filter(Boolean);
  if (!buttons.length) return result;
  return {text:result.text + '\n\nОткройте анкету нужной заявки. Паспорт вводится только в форме. Команды: /new и /status.',
    reply_markup:{inline_keyboard:buttons.map(button=>[button])}};
}
function answer(text, keyboard = home) {
  return {text, reply_markup:{keyboard, resize_keyboard:true}};
}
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
    people: 'Сколько человек должны попасть на один приём? Введите целое число. После этого заявка будет сохранена.',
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
function summary(id, row) {
  return 'Заявка №' + id + ' · ' + routes[row.route || 'fr_vfs'] + ' · ' + row.cities.map(code=>cities[code].name).join(', ') + '\n' +
    (row.category ? row.category + ' · ' + row.button_label : 'Категория визы не указана') + '\n' +
    readableDate(row.first) + ' — ' + readableDate(row.last) + ', ' + row.start + '–' + row.end + '\nЧеловек: ' + row.people;
}

async function conversation(tx, owner, text, draft, config) {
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
  if (/^\/start(?:@europe_unlocked_bot)?(?:\s|$)/i.test(text)) {
    return draft ? showPrompt(draft,'Продолжим незавершённую заявку.') :
      answer('Europe Unlocked · Виза во Францию\nПодача через VFS Global. Создайте заявку на удобные даты. Паспортные данные в чат не присылайте.');
  }
  if (text === 'Мои заявки' || text === '/status') {
    const rows = await tx`select r.id,cities,route,v.category,v.button_label,date_from::text as first,date_to::text as last,
      to_char(time_from,'HH24:MI') as start,to_char(time_to,'HH24:MI') as "end",people
      from booking_intake.requests r left join booking_intake.france_visa_options v on v.id=r.visa_option_id
      where owner_id=${owner} and route='fr_vfs' order by r.id desc limit 10`;
    const body = rows.length ? 'Последние заявки\n\n' + rows.map(row=>summary(row.id,row)).join('\n\n') + '\n\n' + savingStatus : 'Сохранённых заявок пока нет.';
    return draft ? showPrompt(draft,body) : withForms(answer(body),config,owner,rows);
  }
  if (text === cancel[0] || text === '/cancel') return draft ? saveDraft(null) : answer('Открытого черновика нет.');
  if (text === 'Новая заявка' || text === '/new') return draft ? showPrompt(draft) : saveDraft(newDraft);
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
      const route = draft.route || 'fr_vfs';
      const [row] = await tx`insert into booking_intake.requests (owner_id,cities,date_from,date_to,time_from,time_to,people,route,visa_option_id)
        values (${owner},${tx.array(draft.cities)},${draft.first},${draft.last},${draft.start},${draft.end},${people},${route},${draft.visaOptionId}) returning id`;
      await saveDraft(null);
      const saved = {...draft,id:row.id,route,people};
      return withForms(answer('Заявка сохранена.\n' + summary(row.id,saved) + '\n\n' + savingStatus),config,owner,[saved]);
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
    if (prior) return prior.response;
    if (Number(dialog.last_message_id) >= message.message_id) return null;
    const response = await conversation(tx,owner,message.text.trim(),dialog.draft,config);
    await tx`update booking_intake.dialogs set last_message_id=${message.message_id} where owner_id=${owner}`;
    await tx`insert into booking_intake.replies (owner_id,update_id,response) values (${owner},${updateId},${tx.json(response)})`;
    await tx`delete from booking_intake.replies where created_at < now() - interval '3 days'`;
    return response;
  });
}
export async function markDelivered(sql, owner, updateId) {
  await sql`update booking_intake.replies set response='null'::jsonb where owner_id=${owner} and update_id=${updateId}`;
}
