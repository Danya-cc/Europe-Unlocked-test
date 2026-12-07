import { parsePhoneNumberFromString } from 'libphonenumber-js/min';

// The route is authenticated by the bot. Only fields in this catalogue are accepted.
const common = ['lastName','firstName','russianName','sex','birthDate','passport','expiresOn','nationality','email','phone'];
const france = ['firstName','lastName','sex','birthDate','nationality','passport','expiresOn','phone','email'];
const byRoute = {
  fr_vfs: [],
  de_visametric: ['residenceCity','travelFrom','travelTo','serviceLevel','additionalPhone'],
  it_vms: ['issuedOn','issuedBy','documentType','birthPlace','birthCountry','travelFrom','travelTo','homeAddress','occupation','employer','accommodation','expenses','previousBiometrics','submitter','contractName','contractDocument'],
  it_almaviva: ['travelFrom','destinationCity'],
};
const definitions = {
  lastName:['Фамилия латиницей, как в загранпаспорте'],firstName:['Имя (имена) латиницей, как в загранпаспорте'],
  russianName:['Фамилия, имя и отчество (если есть) кириллицей'],
  birthDate:['Дата рождения','date'],passport:['Номер загранпаспорта целиком, включая серию'],
  expiresOn:['Загранпаспорт действителен до','date'],issuedOn:['Дата выдачи загранпаспорта','date'],
  issuedBy:['Кем выдан загранпаспорт'],documentType:['Тип проездного документа'],nationality:['Текущее гражданство'],
  email:['Электронная почта для связи и подтверждения','email'],phone:['Мобильный телефон с кодом страны','tel'],
  sex:['Пол по загранпаспорту'],franceVisasReference:['Номер заполненной анкеты France-Visas'],
  additionalPhone:['Дополнительный телефон с кодом страны','tel'],
  submitter:['Кто будет подавать документы','select',['Сам заявитель','Представитель']],
  contractName:['ФИО лица, заключающего договор с VMS'],
  contractDocument:['Серия и номер паспорта РФ лица, заключающего договор с VMS, если это требуется'],
  residenceCity:['Город проживания'],travelFrom:['Дата начала поездки','date'],travelTo:['Дата окончания поездки','date'],
  serviceLevel:['Тип обслуживания VisaMetric','select',['STANDARD','PRIME TIME','VIP']],
  destinationCity:['Город назначения в Италии'],birthPlace:['Место рождения'],birthCountry:['Страна рождения'],
  homeAddress:['Адрес проживания'],occupation:['Занятие или профессия'],
  employer:['Работодатель или учебное заведение, адрес и телефон, если применимо'],
  accommodation:['Название, адрес и контакты гостиницы или приглашающего лица'],
  expenses:['Кто оплачивает поездку и какими средствами'],previousBiometrics:['Сведения о предыдущей сдаче отпечатков, если известны'],
};
export function fieldsFor(route) {
  const optional = new Set(['franceVisasReference','employer','previousBiometrics','contractDocument','contractName','submitter','additionalPhone']);
  if (!Object.hasOwn(byRoute,route)) throw new Error('Unknown route');
  const keys = route === 'fr_vfs' ? france : [...common,...byRoute[route]];
  return keys.map(key=>{
    const [label,type='text',options] = definitions[key];
    if (route === 'fr_vfs' && key === 'sex') return {key,label,type:'select',options:['Мужской','Женский','X'],required:true};
    return {key,label,type,options,required:!optional.has(key)};
  });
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
  const legacy = route === 'fr_vfs' ? ['russianName','franceVisasReference'] : [];
  if (Object.keys(input).some(key=>!legacy.includes(key) && !fields.some(field=>field.key===key))) fail('Анкета');
  const result = {};
  for (const {key,label,type,options,required} of fields) {
    if (partial && !Object.hasOwn(input,key)) continue;
    if (input[key] != null && typeof input[key] !== 'string') fail(label);
    let value=(input[key] || '').trim();
    if (!value && !required) continue;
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
    if (route === 'fr_vfs' && key === 'phone') {
      const parts = phoneParts(value);
      if (!parts) fail(label);
      value = parts.phone;
    }
    if (route === 'fr_vfs' && key === 'sex') {
      const markers = {m:'Мужской', male:'Мужской', f:'Женский', female:'Женский', x:'X', мужской:'Мужской', женский:'Женский'};
      value = markers[value.toLowerCase()] ?? value;
    }
    if (options && !options.includes(value)) fail(label);
    result[key]=value;
  }
  const day = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(now);
  if (result.birthDate>day) fail(definitions.birthDate[0]);
  if (result.issuedOn && (result.issuedOn>day || result.issuedOn<result.birthDate)) fail(definitions.issuedOn[0]);
  if (result.expiresOn && (result.expiresOn<day || result.expiresOn<=result.birthDate || result.issuedOn>=result.expiresOn)) fail(definitions.expiresOn[0]);
  if (result.travelFrom && result.travelFrom<day) fail(definitions.travelFrom[0]);
  if (result.travelTo && result.travelTo<result.travelFrom) fail(definitions.travelTo[0]);
  if (result.passport && /^(россия|рф|российская федерация|russia|rus|russian federation)$/iu.test(result.nationality) && !/^\d{9}$/.test(result.passport)) fail(definitions.passport[0]);
  return result;
}
