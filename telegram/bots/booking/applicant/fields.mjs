import { parsePhoneNumberFromString } from 'libphonenumber-js/min';

const definitions = {
  firstName: ['Имя (имена) латиницей, как в загранпаспорте'],
  lastName: ['Фамилия латиницей, как в загранпаспорте'],
  sex: ['Пол по загранпаспорту', 'select', ['Мужской', 'Женский', 'X']],
  birthDate: ['Дата рождения', 'date'],
  nationality: ['Текущее гражданство'],
  passport: ['Номер загранпаспорта целиком, включая серию'],
  expiresOn: ['Загранпаспорт действителен до', 'date'],
  phone: ['Мобильный телефон с кодом страны', 'tel'],
  email: ['Электронная почта для связи и подтверждения', 'email'],
};

export function fieldsFor(route) {
  if (route !== 'fr_vfs') throw new Error('Unknown route');
  return Object.entries(definitions).map(([key, [label, type = 'text', options]]) => ({
    key, label, type, options: options?.slice(), required: true,
  }));
}

export function phoneParts(value) {
  const phone = parsePhoneNumberFromString(value, {extract:false});
  if (!phone || !phone.isPossible() || phone.ext) return null;
  return {phone:phone.number, countryCode:phone.countryCallingCode, nationalNumber:phone.nationalNumber};
}

export function validate(route,input,now = new Date()) {
  return validateFields(route,input,now,false);
}

export function validateChatAnswers(input,now = new Date()) {
  return validateFields('fr_vfs',input,now,true);
}

function validateFields(route,input,now,partial) {
  const fields = fieldsFor(route);
  const fail = label=>{throw Object.assign(new Error('Проверьте поле «'+label+'».'),{
    status:400, field:fields.find(field=>field.label===label)?.key,
  });};
  if (!input || Array.isArray(input) || typeof input !== 'object') fail('Анкета');
  // An already open v2 client can still submit its old French form.
  const legacy = ['russianName','franceVisasReference'];
  if (Object.keys(input).some(key=>!legacy.includes(key) && !fields.some(field=>field.key===key))) fail('Анкета');
  const result = {};
  for (const {key,label,type,options} of fields) {
    if (partial && !Object.hasOwn(input,key)) continue;
    if (input[key] != null && typeof input[key] !== 'string') fail(label);
    let value=(input[key] || '').trim();
    if (!value || value.length > 400 || /[\u0000-\u001f]/.test(value)) fail(label);
    if (type==='date') {
      const instant=new Date(value+'T00:00:00Z');
      if (!/^\d{4}-\d\d-\d\d$/.test(value) || !Number.isFinite(+instant) || instant.toISOString().slice(0,10)!==value) fail(label);
    }
    if (key==='passport') {
      value=value.replace(/[\s-]/g,'').toUpperCase();
      if (!/^[A-Z0-9]{5,20}$/.test(value)) fail(label);
    }
    if (['firstName','lastName'].includes(key) && !/^[\p{Script=Latin}][\p{Script=Latin}\p{M} .’'-]*$/u.test(value)) fail(label);
    if (type==='email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) fail(label);
    if (type==='tel' && !/^\+\d{7,15}$/.test(value.replace(/[ ()-]/g,''))) fail(label);
    if (key === 'phone') {
      const parts = phoneParts(value);
      if (!parts) fail(label);
      value = parts.phone;
    }
    if (key === 'sex') {
      const markers = {m:'Мужской', male:'Мужской', f:'Женский', female:'Женский', x:'X', мужской:'Мужской', женский:'Женский'};
      value = markers[value.toLowerCase()] ?? value;
    }
    if (options && !options.includes(value)) fail(label);
    result[key]=value;
  }
  const day = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(now);
  if (result.birthDate>day) fail(definitions.birthDate[0]);
  if (result.expiresOn && (result.expiresOn<day || result.expiresOn<=result.birthDate)) fail(definitions.expiresOn[0]);
  if (result.passport && /^(россия|рф|российская федерация|russia|rus|russian federation)$/iu.test(result.nationality) && !/^\d{9}$/.test(result.passport)) fail(definitions.passport[0]);
  return result;
}
