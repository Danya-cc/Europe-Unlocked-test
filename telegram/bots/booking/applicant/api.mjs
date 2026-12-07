import {createHmac, timingSafeEqual, createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {isDeepStrictEqual} from 'node:util';
import {routes, verifyForm, vfsDashboard} from '../../../../supabase/functions/booking-telegram/launch.mjs';
import {fieldsFor, validate, phoneParts} from './fields.mjs';
import {cities} from '../../../../supabase/functions/booking-telegram/cities.mjs';

const reject=(status,message)=>{throw Object.assign(new Error(message),{status});};
function ownerOf(token, data, now) {
  const invalid=()=>reject(401,'Откройте анкету заново через «Мои заявки» в Telegram.');
  if (typeof data!=='string' || data.length>16384) invalid();
  const params=new URLSearchParams(data), claimed=params.get('hash');
  if (!/^[a-f0-9]{64}$/.test(claimed || '') || new Set(params.keys()).size!==params.size) invalid();
  params.delete('hash');
  params.sort();
  const key=createHmac('sha256','WebAppData').update(token).digest();
  const expected=createHmac('sha256',key).update([...params].map(([k,v])=>k+'='+v).join('\n')).digest('hex');
  if (!timingSafeEqual(Buffer.from(claimed),Buffer.from(expected))) invalid();
  const time=Number(params.get('auth_date'))*1000;
  if (!Number.isSafeInteger(time) || time>now+30000 || time<=now-3600000) invalid();
  let user;
  try { user=JSON.parse(params.get('user')); } catch { invalid(); }
  if (!Number.isSafeInteger(user?.id) || user.id<=0 || user.is_bot) invalid();
  return String(user.id);
}
export function applicantStorage(sql, secret) {
  const key=Buffer.from(secret || '', 'base64');
  if (key.length!==32 || key.toString('base64')!==secret) throw Error('Invalid profile encryption key');
  const tag=(...pieces)=>createHmac('sha256',key).update(JSON.stringify(pieces)).digest();
  const aad=(form,index,owner,version)=>Buffer.from(JSON.stringify([version,form.request,form.route,index,owner]));
  function encrypt(form,index,owner,version,values) {
    const iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(aad(form,index,owner,version));
    const bytes=Buffer.concat([cipher.update(JSON.stringify(values),'utf8'),cipher.final()]);
    return Buffer.concat([iv,cipher.getAuthTag(),bytes]);
  }
  function decrypt(form,owner,row) {
    const bytes=row.encrypted_data;
    const dec=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
    dec.setAAD(aad(form,row.applicant_no,owner,row.form_version));
    dec.setAuthTag(bytes.subarray(12,28));
    return Buffer.concat([dec.update(bytes.subarray(28)),dec.final()]);
  }
  // Only for the trusted booking worker. No HTTP route returns applicant data.
  async function readForBooking({request,route,people},ownerId) {
    const form={request:String(request),route,people};
    const owner=String(ownerId);
    const rows=await sql`select applicant_no,form_version,encrypted_data from applicant_intake.forms
      where request_id=${form.request} and route=${form.route} and owner_tag=${tag('owner',owner)}
      and form_version=2 order by applicant_no`;
    if (!rows.length || rows.length!==form.people || rows.some((row,i)=>row.applicant_no!==i+1))
      reject(409,'Нужны заполненные анкеты и разрешение на запись от всех участников.');
    return rows.map(row=>JSON.parse(decrypt(form,owner,row).toString('utf8')));
  }
  async function progress(form, owner) {
    const [row]=await sql`select count(*)::int as count from applicant_intake.forms where request_id=${form.request} and route=${form.route} and owner_tag=${tag('owner',owner)} and form_version=2`;
    return row.count;
  }
  async function save(form,owner,index,values,hosted) {
    if (!Number.isInteger(index) || index<1 || index>form.people) reject(400,'Проверьте номер участника.');
    // A chat answer is part of the webhook transaction; reuse it with a savepoint.
    const transaction = sql.savepoint || sql.begin;
    return transaction(async tx=>{
      await tx`select pg_advisory_xact_lock(${form.request}::bigint)`;
      const [old]=await tx`select applicant_no,route,form_version,encrypted_data,owner_tag from applicant_intake.forms where request_id=${form.request} and applicant_no=${index}`;
      if (old && (!Buffer.from(old.owner_tag).equals(tag('owner',owner)) || old.route!==form.route)) reject(403,'Нет доступа к заявке.');
      if (old?.form_version===2) {
        const prior = JSON.parse(decrypt(form,owner,old).toString('utf8'));
        if (!isDeepStrictEqual(prior,values) && !(form.route==='fr_vfs' && isDeepStrictEqual(validate(form.route,prior),values))) {
          reject(409,'Для этого участника уже сохранена другая анкета. Откройте заявку заново.');
        }
      } else {
        const [row]=await tx`select count(*)::int as count from applicant_intake.forms where request_id=${form.request} and route=${form.route} and owner_tag=${tag('owner',owner)} and form_version=2`;
        if (index!==row.count+1) reject(409,'Обновите форму и заполните участников по очереди.');
        const data=encrypt(form,index,owner,2,values);
        try {
          await tx`insert into applicant_intake.forms(request_id,applicant_no,route,owner_tag,passport_tag,form_version,encrypted_data)
            values (${form.request},${index},${form.route},${tag('owner',owner)},${tag('passport',form.request,values.passport)},2,${data})
            on conflict (request_id,applicant_no) do update set form_version=2, consent_at=now(),
            encrypted_data=excluded.encrypted_data,passport_tag=excluded.passport_tag
            where applicant_intake.forms.form_version=1`;
        } catch(error) {
          if (error.code==='23505') reject(409,'Этот паспорт уже указан в заявке.');
          throw error;
        }
      }
      if (hosted) {
        const [saved] = await tx`select count(*)::int as count from applicant_intake.forms
          where request_id=${form.request} and owner_tag=${tag('owner',owner)} and route=${form.route} and form_version=2`;
        const [updated] = await tx`update booking_intake.requests set profiles_saved=${saved.count},
          profiles_ready_at=case when people=${saved.count} then coalesce(profiles_ready_at,now()) end,
          profiles_test_only=${hosted.testOnly}
          where id=${form.request} and owner_id=${owner} and route=${form.route} and people=${form.people}
            and visa_option_id is not null and (profiles_saved=0 or profiles_test_only=${hosted.testOnly})
          returning id`;
        if (!updated) reject(409,'Откройте «Мои заявки» и проверьте выбранную категорию визы.');
      }
    });
  }
  // Server-side only. A live consumer cannot pick up a test request by mistake.
  async function readReadyRequest(requestId, {testOnly = false} = {}) {
    const [row] = await sql`select id::text, owner_id::text, route, people, cities, category, subcategory,
        date_from::text, date_to::text, to_char(time_from,'HH24:MI') as time_from,
        to_char(time_to,'HH24:MI') as time_to from booking_intake.profile_handoff
      where id=${requestId} and profiles_test_only=${testOnly}`;
    if (!row) reject(409,'Заявка ещё не передана для оформления.');
    const applicants = await readForBooking({request:row.id,route:row.route,people:row.people}, row.owner_id);
    const {owner_id, ...criteria} = row;
    return {...criteria, testOnly, applicants:applicants.map(person => {
      const {russianName, franceVisasReference, ...fields} = person;
      const phone = phoneParts(fields.phone);
      if (!phone) reject(409,'Уточните международный номер телефона заявителя.');
      return {...fields, phone:phone.phone, phoneCountryCode:phone.countryCode, phoneNumber:phone.nationalNumber};
    })};
  }
  function sealChatDraft(form,owner,index,testOnly,values) {
    return encrypt(form,index,owner,'chat-v1:'+testOnly,values);
  }
  function openChatDraft(form,owner,index,testOnly,bytes) {
    const row={encrypted_data:bytes,applicant_no:index,form_version:'chat-v1:'+testOnly};
    return JSON.parse(decrypt(form,owner,row).toString('utf8'));
  }
  async function passportInUse(form,index,passport) {
    const [row]=await sql`select 1 from applicant_intake.forms where request_id=${form.request}
      and passport_tag=${tag('passport',form.request,passport)} and applicant_no<>${index}`;
    return Boolean(row);
  }
  return {progress,save,readForBooking,readReadyRequest,sealChatDraft,openChatDraft,passportInUse};
}

export function createProfileApi({sql,botToken,encryptionKey,now=Date.now,hosted=null}) {
  if (!botToken) throw Error('Missing bot token');
  const db = applicantStorage(sql,encryptionKey);
  return async function handleProfile(action,body) {
    const instant = now();
    const owner = ownerOf(botToken,body?.initData,instant);
    const form = verifyForm(botToken,owner,body?.grant,instant);
    if (!form) reject(403,'Ссылка устарела. Откройте анкету через «Мои заявки».');
    let criteria;
    let testOnly = hosted?.testOnly ?? false;
    if (hosted) {
      const [row] = await sql`select r.cities, v.category, v.button_label as subcategory, r.profiles_saved, r.profiles_test_only
        from booking_intake.requests r join booking_intake.france_visa_options v on v.id=r.visa_option_id
        where r.id=${form.request} and r.owner_id=${owner} and r.route=${form.route} and r.people=${form.people}`;
      if (!row) reject(409,'Создайте заявку с выбранным городом, категорией и подкатегорией через /new.');
      criteria = {cities:row.cities.map(code => cities[code].name), category:row.category, subcategory:row.subcategory};
      if (row.profiles_saved > 0) testOnly = row.profiles_test_only;
    }
    if (action === 'save') {
      if (testOnly && body.testData!==true) reject(400,'Для этой проверки используйте вымышленные данные.');
      if (!testOnly && body.testData===true) reject(409,'Режим анкеты изменился. Откройте её заново.');
      if (body.formVersion!==2) reject(409,'Откройте актуальную анкету через «Мои заявки».');
      if (body.consent!==true) reject(400,'Подтвердите сохранение анкеты.');
      const values = validate(form.route,body.values,new Date(instant));
      if (body.phoneCountryCode !== undefined && body.phoneCountryCode !== phoneParts(values.phone)?.countryCode) {
        reject(400,'Проверьте международный код и номер телефона.');
      }
      await db.save(form,owner,body.index,values,hosted && {testOnly});
    }
    const saved = await db.progress(form,owner);
    return {request:form.request, label:routes[form.route], criteria, testOnly,
      people:form.people, saved, fields:fieldsFor(form.route),
      continueUrl:saved===form.people ? vfsDashboard : null};
  };
}
