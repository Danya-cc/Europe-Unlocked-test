import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {createHmac, timingSafeEqual, createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import postgres from 'postgres';
import {routes, verifyForm} from '../../../../supabase/functions/booking-telegram/launch.mjs';
import {fieldsFor, validate} from './fields.mjs';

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
function storage(sql, secret) {
  const key=Buffer.from(secret || '', 'base64');
  if (key.length!==32 || key.toString('base64')!==secret) throw Error('Invalid profile encryption key');
  const tag=(...pieces)=>createHmac('sha256',key).update(JSON.stringify(pieces)).digest();
  const aad=(form,index,owner)=>Buffer.from(JSON.stringify([1,form.request,form.route,index,owner]));
  async function progress(form, owner) {
    const [row]=await sql`select count(*)::int as count from applicant_intake.forms where request_id=${form.request} and owner_tag=${tag('owner',owner)}`;
    return row.count;
  }
  async function save(form,owner,index,values) {
    if (!Number.isInteger(index) || index<1 || index>form.people) reject(400,'Проверьте номер участника.');
    return sql.begin(async tx=>{
      await tx`select pg_advisory_xact_lock(${form.request}::bigint)`;
      const [old]=await tx`select encrypted_data,owner_tag from applicant_intake.forms where request_id=${form.request} and applicant_no=${index}`;
      const clear=Buffer.from(JSON.stringify(values));
      if (old) {
        if (!old.owner_tag.equals(tag('owner',owner))) reject(403,'Нет доступа к заявке.');
        const bytes=old.encrypted_data;
        const dec=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
        dec.setAAD(aad(form,index,owner)); dec.setAuthTag(bytes.subarray(12,28));
        const prior=Buffer.concat([dec.update(bytes.subarray(28)),dec.final()]);
        if (!prior.equals(clear)) reject(409,'Для этого участника уже сохранена другая анкета. Откройте заявку заново.');
        return;
      }
      const [row]=await tx`select count(*)::int as count from applicant_intake.forms where request_id=${form.request} and owner_tag=${tag('owner',owner)}`;
      if (index!==row.count+1) reject(409,'Обновите форму и заполните участников по очереди.');
      const iv=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(aad(form,index,owner));
      const data=Buffer.concat([cipher.update(clear),cipher.final()]);
      try {
        await tx`insert into applicant_intake.forms(request_id,applicant_no,route,owner_tag,passport_tag,encrypted_data)
          values (${form.request},${index},${form.route},${tag('owner',owner)},${tag('passport',form.request,values.passport)},${Buffer.concat([iv,cipher.getAuthTag(),data])})`;
      } catch(error) {
        if (error.code==='23505') reject(409,'Этот паспорт уже указан в заявке.');
        throw error;
      }
    });
  }
  return {progress,save};
}
export function applicantServer({sql,botToken,encryptionKey,now=Date.now}) {
  if (!botToken) throw Error('Missing bot token');
  const db=storage(sql,encryptionKey);
  return createServer(async (req,res)=>{
    const path=(req.url || '').split('?')[0];
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' https://telegram.org/js/telegram-web-app.js; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://*.web.telegram.org");
    function json(status,data) {
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(data));
    }
    try {
      const files={'/':['index.html','text/html'],'/profile.js':['profile.js','text/javascript'],'/profile.css':['profile.css','text/css']};
      if (req.method==='GET' && Object.hasOwn(files,path)) {
        const [name,type]=files[path]; const file=await readFile(new URL(name,import.meta.url));
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'}); return res.end(file);
      }
      if (req.method!=='POST' || !['/form','/save'].includes(path)) return json(404,{error:'Страница не найдена.'});
      if (req.headers['content-type']?.split(';')[0]!=='application/json') return json(415,{error:'Ожидается JSON.'});
      const chunks=[];let size=0;
      for await (const chunk of req) {
        size+=chunk.length;
        if (size>65536) reject(413,'Анкета слишком большая.');
        chunks.push(chunk);
      }
      let body;
      try {body=JSON.parse(Buffer.concat(chunks).toString());} catch {reject(400,'Некорректная форма.');}
      const owner=ownerOf(botToken,body?.initData,now());
      const form=verifyForm(botToken,owner,body?.grant,now());
      if (!form) reject(403,'Ссылка устарела. Откройте анкету через «Мои заявки».');
      if (path==='/save') {
        if (body.consent!==true) reject(400,'Подтвердите сохранение анкеты.');
        await db.save(form,owner,body.index,validate(form.route,body.values,new Date(now())));
      }
      return json(200,{request:form.request,label:routes[form.route],people:form.people,saved:await db.progress(form,owner),fields:fieldsFor(form.route)});
    } catch(error) {
      json(error.status || 503,{error:error.status ? error.message : 'Хранилище временно недоступно. Попробуйте ещё раз.'});
    }
  });
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const url=process.env.BOOKING_PROFILE_DATABASE_URL;
  if (!url) throw Error('Set BOOKING_PROFILE_DATABASE_URL');
  const sql=postgres(url,{max:4,prepare:false,onnotice(){}});
  await sql`select request_id from applicant_intake.forms limit 0`;
  const server=applicantServer({sql,botToken:process.env.BOOKING_BOT_TOKEN,encryptionKey:process.env.BOOKING_PROFILE_ENCRYPTION_KEY});
  server.listen(Number(process.env.PORT || 3010),process.env.BOOKING_HOST || '127.0.0.1');
}
