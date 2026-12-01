const cities = {
  moscow: { name: 'Москва', zone: 'Europe/Moscow' },
  spb: { name: 'Санкт-Петербург', zone: 'Europe/Moscow' },
  ekb: { name: 'Екатеринбург', zone: 'Asia/Yekaterinburg' },
};
const cityCodes = Object.keys(cities);
const home = [['Новая заявка', 'Мои заявки']];
const cancel = ['Отменить черновик'];
const savingStatus = 'Статус: ожидает подключения календаря VFS. Записи на приём пока нет.';
function answer(text, keyboard = home) {
  return {text, reply_markup:{keyboard, resize_keyboard:true}};
}
function prompt(draft, error = '') {
  const lead = error ? error + '\n\n' : '';
  const questions = {
    city: 'В каком городе вам удобно подать документы? Выберите кнопку или напишите несколько городов через запятую.',
    from: 'С какой даты вам удобно прийти? Введите дату в формате ДД.ММ.ГГГГ.',
    to: 'До какой даты включительно вам удобно прийти? Введите ДД.ММ.ГГГГ.',
    hours: 'В какие часы вы можете прийти? Укажите диапазон, например 09:30-16:00. Время местное для каждого города.',
    people: 'Сколько человек должны попасть на один приём? Введите целое число. После этого заявка будет сохранена.',
  };
  const choices = {city:[cityCodes.map(code=>cities[code].name),['Все города']], hours:[['Любое время']], people:[['1','2','3','4']]};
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
  return 'Заявка №' + id + ' · ' + row.cities.map(code=>cities[code].name).join(', ') + '\n' +
    readableDate(row.first) + ' — ' + readableDate(row.last) + ', ' + row.start + '–' + row.end + '\nЧеловек: ' + row.people;
}

async function conversation(tx, owner, text, draft) {
  async function saveDraft(next) {
    await tx`update booking_intake.dialogs set draft=${next ? tx.json(next) : null} where owner_id=${owner}`;
    return next ? prompt(next) : answer('Черновик отменён.');
  }
  if (/^\/start(?:@europe_unlocked_bot)?(?:\s|$)/i.test(text)) {
    return draft ? prompt(draft,'У вас есть незавершённая заявка на визу во Францию.') :
      answer('Europe Unlocked · Виза во Францию\nЗдесь можно оставить условия для записи в визовый центр. Календарь VFS пока не подключён. Паспорт, пароль и коды присылать не нужно.');
  }
  if (text === 'Мои заявки' || text === '/status') {
    const rows = await tx`select id,cities,date_from::text as first,date_to::text as last,
      to_char(time_from,'HH24:MI') as start,to_char(time_to,'HH24:MI') as "end",people
      from booking_intake.requests where owner_id=${owner} order by id desc limit 10`;
    const body = rows.length ? 'Последние заявки\n\n' + rows.map(row=>summary(row.id,row)).join('\n\n') + '\n\n' + savingStatus : 'Сохранённых заявок пока нет.';
    return draft ? prompt(draft,body) : answer(body);
  }
  if (text === cancel[0] || text === '/cancel') return draft ? saveDraft(null) : answer('Открытого черновика нет.');
  if (text === 'Новая заявка' || text === '/new') return draft ? prompt(draft) : saveDraft({step:'city'});
  if (!draft) return answer('Выберите «Новая заявка» или «Мои заявки».');
  switch (draft.step) {
    case 'city': {
      const codes = text === 'Все города' ? cityCodes : text.split(',').map(name=>
        cityCodes.find(code=>cities[code].name.toLowerCase() === name.trim().toLowerCase()));
      if (codes.includes(undefined)) return prompt(draft,'Выберите город из списка.');
      return saveDraft({step:'from',cities:[...new Set(codes)]});
    }
    case 'from': {
      const first = parseDate(text);
      if (!first || draft.cities.every(code=>first < today(cities[code].zone))) return prompt(draft,'Введите действительную дату, начиная с сегодняшнего дня.');
      return saveDraft({...draft,step:'to',first});
    }
    case 'to': {
      const last = parseDate(text);
      if (!last || last < draft.first) return prompt(draft,'Последняя дата не может быть раньше первой.');
      return saveDraft({...draft,step:'hours',last});
    }
    case 'hours': {
      const match = /^([01]\d:[0-5]\d|2[0-3]:[0-5]\d)\s*[-–—]\s*([01]\d:[0-5]\d|2[0-3]:[0-5]\d)$/.exec(text);
      if (text !== 'Любое время' && (!match || match[1] > match[2])) return prompt(draft,'Проверьте часы начала и окончания.');
      return saveDraft({...draft,step:'people',start:match?.[1] || '00:00',end:match?.[2] || '23:59'});
    }
    case 'people': {
      const people = Number(text);
      if (!/^\d+$/.test(text) || !Number.isSafeInteger(people) || people < 1 || people > 2147483647) return prompt(draft,'Введите положительное целое число.');
      if (draft.cities.every(code=>draft.last < today(cities[code].zone))) return saveDraft({step:'from',cities:draft.cities});
      const [row] = await tx`insert into booking_intake.requests (owner_id,cities,date_from,date_to,time_from,time_to,people)
        values (${owner},${tx.array(draft.cities)},${draft.first},${draft.last},${draft.start},${draft.end},${people}) returning id`;
      await saveDraft(null);
      return answer('Заявка сохранена.\n' + summary(row.id,{...draft,people}) + '\n\n' + savingStatus);
    }
    default: throw new Error('Invalid intake state');
  }
}

export async function handleUpdate(sql, message, updateId) {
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
    const response = await conversation(tx,owner,message.text.trim(),dialog.draft);
    await tx`update booking_intake.dialogs set last_message_id=${message.message_id} where owner_id=${owner}`;
    await tx`insert into booking_intake.replies (owner_id,update_id,response) values (${owner},${updateId},${tx.json(response)})`;
    await tx`delete from booking_intake.replies where created_at < now() - interval '3 days'`;
    return response;
  });
}
export async function markDelivered(sql, owner, updateId) {
  await sql`update booking_intake.replies set response='null'::jsonb where owner_id=${owner} and update_id=${updateId}`;
}
