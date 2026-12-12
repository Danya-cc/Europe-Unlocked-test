import { applicantStorage } from './api.mjs';
import { fieldsFor, validate, validateChatAnswers } from './fields.mjs';

const route = 'fr_vfs';
const fields = fieldsFor(route);
const pause = 'Мои заявки';
const back = 'Назад';
const cancel = 'Отменить черновик';
const consentLabel = testOnly => testOnly ? 'Согласен на тестовую анкету' : 'Согласен на сохранение';
const questions = {
  firstName: 'Введите имя или имена латиницей, как в загранпаспорте.',
  lastName: 'Введите фамилию латиницей, как в загранпаспорте.',
  sex: 'Выберите пол, указанный в загранпаспорте.',
  birthDate: 'Введите дату рождения в формате ДД.ММ.ГГГГ.',
  nationality: 'Укажите текущее гражданство. Можно выбрать Россию или написать другую страну.',
  passport: 'Введите полный номер загранпаспорта, включая серию. Для российского паспорта это 9 цифр.',
  expiresOn: 'До какой даты действует загранпаспорт? Введите ДД.ММ.ГГГГ.',
  phone: 'Введите телефон целиком, начиная с + и кода страны.',
  email: 'Введите электронную почту заявителя. Это последний вопрос.',
};

export function answer(text, keyboard = [['Новая заявка', pause]]) {
  return {text, reply_markup:{keyboard, resize_keyboard:true}};
}

function question(form, index, testOnly, values, note = '') {
  const heading = 'Заявка №' + form.request + ' · Заявитель ' + index + ' из ' + form.people + '.\n';
  const intro = note ? note + '\n\n' + heading : heading;
  if (!values) {
    const notice = testOnly ? 'Тестовая анкета. Вводите только вымышленные данные.' : 'Анкета для записи в VFS.';
    return answer(intro + notice + ' Ответы останутся в этом чате Telegram. Разрешаете сохранить анкету этого заявителя?',
      [[consentLabel(testOnly)], [pause, cancel]]);
  }
  const field = fields.find(item => !Object.hasOwn(values,item.key));
  const choices = field.options || (field.key === 'nationality' ? ['Россия'] : []);
  const keyboard = choices.length ? [choices] : [];
  if (Object.keys(values).length) keyboard.push([back]);
  keyboard.push([pause, cancel]);
  return answer(intro + questions[field.key], keyboard);
}

function dateAnswer(text) {
  return text.replace(/^(\d{2})[./](\d{2})[./](\d{4})$/, '$3-$2-$1');
}

// Called inside handleUpdate's private-chat, owner-locked, deduplicated transaction.
export async function chatProfile(tx, ownerId, requestId, config, action, text = '', note = '') {
  const owner = String(ownerId);
  const unavailable = () => answer('Эта анкета недоступна. Откройте свои заявки через /status.');
  if (!/^[1-9]\d{0,18}$/.test(requestId) || BigInt(requestId) > 9223372036854775807n) return unavailable();
  const locks = await tx`select pg_advisory_xact_lock(id) from booking_intake.requests
    where id=${requestId} and owner_id=${owner} and route=${route} and visa_option_id is not null`;
  if (!locks.length) return unavailable();
  const [row] = await tx`select r.people, r.profiles_saved, r.profiles_test_only,
    d.applicant_no, d.test_only, d.encrypted_data
    from booking_intake.requests r left join applicant_intake.chat_drafts d on d.request_id=r.id
    where r.id=${requestId} and r.owner_id=${owner}`;
  const form = {request:requestId, route, people:row.people};
  const index = row.profiles_saved + 1;
  const clearAnswers = () => tx`delete from applicant_intake.chat_drafts where request_id=${requestId}`;
  const close = () => tx`update booking_intake.dialogs set draft=null
    where owner_id=${owner} and draft->>'step'='profile' and draft->>'requestId'=${requestId}`;
  if (action === 'cancel' || index > form.people) {
    await clearAnswers();
    await close();
    return answer(index > form.people ? 'Все анкеты заявки №' + requestId + ' уже сохранены. Статус — /status.' :
      'Ввод прерван. Ответы незавершённого участника удалены из черновика. Сохранено анкет: ' +
      row.profiles_saved + ' из ' + form.people + '. Вернуться к заявке можно через /status.');
  }
  // An already-issued web link can complete the same participant between chat replies.
  const continuedElsewhere = row.applicant_no != null && row.applicant_no !== index;
  if (continuedElsewhere) {
    await clearAnswers();
    note = 'Предыдущая анкета уже сохранена.';
  }
  const testHost = config?.testOnly !== false;
  const testOnly = row.profiles_saved ? row.profiles_test_only : (row.test_only ?? testHost);
  if (testHost && !testOnly) return answer('Эта заявка создана для действующего приёма. Сейчас чат принимает только тестовые анкеты.');
  if (action === 'resume') {
    await tx`update booking_intake.dialogs set draft=${tx.json({step:'profile',requestId})} where owner_id=${owner}`;
  }
  const existing = !continuedElsewhere && row.encrypted_data;
  if (!existing && (action !== 'answer' || continuedElsewhere || text !== consentLabel(testOnly))) {
    return question(form,index,testOnly,null,note);
  }
  const secret = config?.encryptionKey || (await tx`select decrypted_secret from vault.decrypted_secrets
    where name='booking_profile_encryption_v1'`)[0]?.decrypted_secret;
  const store = applicantStorage(tx,secret);
  let values = existing ? store.openChatDraft(form,owner,index,testOnly,existing) : {};
  const persist = () => tx`insert into applicant_intake.chat_drafts(request_id, applicant_no, test_only, encrypted_data)
    values (${requestId},${index},${testOnly},${store.sealChatDraft(form,owner,index,testOnly,values)})
    on conflict (request_id) do update set applicant_no=excluded.applicant_no, test_only=excluded.test_only,
    encrypted_data=excluded.encrypted_data`;
  if (!existing) {
    await persist();
    return question(form,index,testOnly,values);
  }
  if (action === 'resume') return question(form,index,testOnly,values,note);
  const current = fields.findIndex(field => !Object.hasOwn(values,field.key));
  if (text === back) {
    if (current > 0) {
      delete values[fields[current-1].key];
      await persist();
    }
    return question(form,index,testOnly,values);
  }
  const field = fields[current];
  if (text.startsWith('/') || text === consentLabel(testOnly)) return question(form,index,testOnly,values);
  try {
    const proposed = {...values, [field.key]:field.type === 'date' ? dateAnswer(text) : text};
    values = current === fields.length - 1 ? validate(route,proposed) : validateChatAnswers(proposed);
  } catch (error) {
    if (error.status !== 400) throw error;
    // A previously valid expiry can have passed while the chat was paused.
    const invalid = fields.findIndex(item => item.key === error.field);
    if (invalid >= 0 && invalid < current) {
      for (const item of fields.slice(invalid)) delete values[item.key];
      await persist();
    }
    return question(form,index,testOnly,values,error.message);
  }
  if (field.key === 'passport' && await store.passportInUse(form,index,values.passport)) {
    delete values.passport;
    return question(form,index,testOnly,values,'Этот паспорт уже указан у другого участника заявки.');
  }
  if (current < fields.length - 1) {
    await persist();
    return question(form,index,testOnly,values);
  }
  await store.save(form,owner,index,values,{testOnly});
  const progress = 'Анкета сохранена. Заполнено ' + index + ' из ' + form.people + '.';
  if (index < form.people) return question(form,index+1,testOnly,null,progress);
  await close();
  return answer(progress + ' Заявка №' + requestId + (testOnly ?
    ' готова для теста. Запись в VFS не оформлена.' : ' готова к подбору времени.') + ' Статус — /status.');
}
