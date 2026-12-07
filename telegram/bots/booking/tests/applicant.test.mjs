import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomBytes,createHmac} from 'node:crypto';
import {temporaryPostgres} from './store-postgres.mjs';
import {applicantServer,applicantStorage} from '../applicant/server.mjs';
import {fieldsFor,validate} from '../applicant/fields.mjs';
import {formButton} from '../../../../supabase/functions/booking-telegram/launch.mjs';
import {handleUpdate} from '../../../../supabase/functions/booking-telegram/flow.mjs';
import {profileHttp} from '../../../../supabase/functions/booking-profile/http.mjs';
import {createProfileApi} from '../applicant/api.mjs';
import {runIntake, watchIntake} from '../applicant/run.mjs';
import {consumeCalendar, publishCalendarEvent} from '../applicant/calendar.mjs';
import {PDFDocument} from 'pdf-lib';

let cluster,server,base;
const token='test-token', owner=87654;
function auth(id) {
  const params=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),query_id:'local',user:JSON.stringify({id})});
  params.sort();
  const secret=createHmac('sha256','WebAppData').update(token).digest();
  const hash=createHmac('sha256',secret).update([...params].map(([k,v])=>k+'='+v).join('\n')).digest('hex');
  params.set('hash',hash);return params.toString();
}
const encryptionKey=randomBytes(32).toString('base64');
const common={sex:'F',firstName:'TEST',lastName:'PERSON',birthDate:'2000-02-01',passport:'01 2345678',nationality:'Россия',expiresOn:'2090-01-01',email:'sample@example.com',phone:'+79990000000'};
const values={...common,russianName:'Тест Тест',franceVisasReference:'FRA123456'};
before(async()=>{
  cluster=await temporaryPostgres();
  for (const path of ['../../../../supabase/migrations/20261201000200_booking_intake.sql','../../../../supabase/migrations/20261204000100_intake_routes.sql','../../../../supabase/migrations/20261206193341_expand_french_intake_cities.sql','../../../../supabase/migrations/20261207125056_france_visa_options.sql','../../../../supabase/migrations/20261207133109_applicant_profile_handoff.sql','../../../../supabase/migrations/20261207144257_france_calendar_signals.sql','../../../../supabase/migrations/20261207150330_applicant_chat_drafts.sql'])
    await cluster.sql.unsafe(await readFile(new URL(path,import.meta.url),'utf8'));
  server=applicantServer({sql:cluster.sql,botToken:token,encryptionKey,hosted:{testOnly:true}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{if(server)await new Promise(resolve=>server.close(resolve));await cluster?.close();});

async function publishSlot({city,subcategory,date,time=null,places=null,checkedAt,testOnly=false,available=true}) {
  const [option]=await cluster.sql`select category from booking_intake.france_visa_options where vfs_name=${subcategory}`;
  return publishCalendarEvent(cluster.sql,testOnly?'sandbox':'live',{scope:'shared',route:'fr_vfs',appointmentType:'standard',
    city,category:option.category,subcategory,date,time,places,checkedAt,available},new Date(checkedAt));
}
test('previously issued form links still save a group, handle retries and enforce ownership',async()=>{
  let id=0;
  const send=text=>handleUpdate(cluster.sql,{message_id:++id,from:{id:owner},chat:{id:owner,type:'private'},text},id,{url:'https://forms.example.com/',token});
  let result;
  for (const text of ['/new','Пермь, Омск','Краткосрочная виза','Другие краткосрочные визы','01.01.2079','02.01.2079','Любое время','2']) result=await send(text);
  assert.doesNotMatch(JSON.stringify(result),/web_app/);
  const [row]=await cluster.sql`select id,route,people from booking_intake.requests where owner_id=${owner}`;
  const oldLink=formButton({url:'https://forms.example.com/',token},owner,row);
  const grant=new URL(oldLink.web_app.url).searchParams.get('form');
  const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({grant,initData:auth(owner),...body})});
  assert.equal((await post('/form',{initData:auth(owner+1)})).status,403);
  assert.equal((await post('/form',{initData:'fake'})).status,401);
  assert.equal((await post('/form',{grant:grant.replace('fr_vfs','it_almaviva')})).status,403);
  const data=await (await post('/form',{})).json();
  assert.equal(data.saved,0);assert.equal(data.people,2);
  assert.deepEqual(data.criteria.cities,['Пермь','Омск']);
  assert.equal(data.continueUrl,null);
  const body={index:1,consent:true,testData:true,formVersion:2,values:common,phoneCountryCode:'7'};
  const db=applicantStorage(cluster.sql,encryptionKey);
  const form={request:data.request,route:'fr_vfs',people:2};
  assert.equal((await post('/save',{...body,formVersion:1})).status,409);
  assert.equal((await post('/save',{...body,consent:false})).status,400);
  assert.equal((await post('/save',{...body,testData:false})).status,400);
  assert.equal((await post('/save',{...body,phoneCountryCode:'44'})).status,400);
  assert.equal((await post('/save',{...body,index:2})).status,409);
  const results=await Promise.all([post('/save',body),post('/save',body)]);
  assert.deepEqual(results.map(r=>r.status),[200,200]);
  await assert.rejects(db.readForBooking(form,owner),{status:409});
  await assert.rejects(db.readReadyRequest(data.request,{testOnly:true}),{status:409});
  assert.match((await send('/status')).text,/Заполнено анкет: 1 из 2/);
  assert.equal((await post('/save',{...body,index:2})).status,409);
  assert.equal((await post('/save',{...body,index:2,values:{...values,passport:'01 2345679'}})).status,200);
  const finished=await (await post('/form',{})).json();
  assert.equal(finished.saved,2);
  assert.equal(finished.continueUrl,'https://visa.vfsglobal.com/rus/ru/fra/dashboard');
  const queued=await db.readReadyRequest(data.request,{testOnly:true});
  assert.equal(queued.subcategory,'Другие краткосрочные визы');
  assert.equal(queued.applicants[0].phoneCountryCode,'7');
  assert.equal(queued.applicants[0].phoneNumber,'9990000000');
  await assert.rejects(db.readReadyRequest(data.request),{status:409});
  const [beforeRetry]=await cluster.sql`select profiles_ready_at from booking_intake.requests where id=${data.request}`;
  assert.equal((await post('/save',{...body,index:2,values:{...common,passport:'01 2345679'}})).status,200);
  const [afterRetry]=await cluster.sql`select profiles_ready_at from booking_intake.requests where id=${data.request}`;
  assert.deepEqual(afterRetry,beforeRetry);
  const rows=await cluster.sql`select encrypted_data from applicant_intake.forms`;
  assert.equal(rows.length,2);
  const applicants=await db.readForBooking(form,owner);
  assert.deepEqual(applicants[0],{...common,sex:'Женский',passport:'012345678'});
  assert.equal(applicants[1].passport,'012345679');
  await assert.rejects(db.readForBooking(form,owner+1),{status:409});
  await assert.rejects(db.readForBooking({...form,route:'de_visametric'},owner),{status:409});
  for (const row of rows) assert.equal(row.encrypted_data.includes(Buffer.from('012345678')),false);
  const status=await send('/status');
  assert.match(status.text,/Тестовые анкеты готовы/);
  assert.doesNotMatch(JSON.stringify(status),/012345678|sample@example/);
  assert.doesNotMatch(JSON.stringify(status.reply_markup),/web_app|Заполнить анкету/);
});
test('provider fields and invalid dates, shared booking identity, no credential fields',()=>{
  for(const route of ['fr_vfs','de_visametric','it_vms','it_almaviva']){
    const fields=fieldsFor(route);
    const keys=fields.map(field=>field.key);
    if (route==='fr_vfs') assert.deepEqual(keys,['firstName','lastName','sex','birthDate','nationality','passport','expiresOn','phone','email']);
    else assert.ok(keys.includes('russianName'));
    for(const key of ['firstName','lastName','passport','expiresOn','sex','birthDate','nationality','phone','email']){
      assert.equal(fields.filter(field=>field.key===key && field.required).length,1);
    }
    assert.ok(keys.includes('passport'));assert.ok(!keys.includes('password'));
  }
  const form={...common,russianName:'Тест',destinationCity:'Рим',travelFrom:'2080-01-01'};
  assert.equal(validate('it_almaviva',form).passport,'012345678');
  assert.throws(()=>validate('it_almaviva',{...form,expiresOn:''}));
  assert.throws(()=>validate('it_almaviva',{...form,birthDate:'1999-02-29'}));
  assert.throws(()=>validate('de_visametric',{...values,passport:'12345'}));
  assert.throws(()=>validate('de_visametric',{...values,expiresOn:''}));
});

test('a partially completed pre-chat request resumes with the next applicant and discards a superseded draft',async()=>{
  const db=cluster.sql, uid=87659;
  await db`insert into booking_intake.dialogs(owner_id) values(${uid})`;
  const [request]=await db`insert into booking_intake.requests(owner_id,cities,route,date_from,date_to,time_from,time_to,people,visa_option_id)
    select ${uid},array['omsk'],'fr_vfs','2080-01-01','2080-01-02','09:00','12:00',2,id from booking_intake.france_visa_options
    where category='Краткосрочная виза' and button_label='Другие краткосрочные визы'
    returning id,route,people`;
  const issued=formButton({url:'https://forms.example.com/',token},uid,request);
  const grant=new URL(issued.web_app.url).searchParams.get('form');
  const legacy=createProfileApi({sql:db,botToken:token,encryptionKey,hosted:{testOnly:true}});
  let n=0;
  const reply=text=>handleUpdate(db,{message_id:++n,from:{id:uid},chat:{type:'private',id:uid},text},n,{encryptionKey,testOnly:true});
  const button='Заполнить анкету №'+request.id;
  assert.ok((await reply('/status')).reply_markup.keyboard.flat().includes(button));
  await reply(button);
  await reply('Согласен на тестовую анкету');
  await reply('SUPERSEDED');
  await legacy('save',{grant,initData:auth(uid),index:1,formVersion:2,consent:true,testData:true,values:common});
  assert.equal((await db`select 1 from applicant_intake.chat_drafts where request_id=${request.id}`).length,0);
  assert.match((await reply('LEFTOVER')).text,/Заявитель 2 из 2/);
  assert.match((await reply(button)).text,/Разрешаете/);
  let result;
  for (const text of ['Согласен на тестовую анкету','NEW','PERSON','Женский','19.02.2000','Россия','011234569',
    '01.01.2090','+79990000000','mixed-test@example.com']) result=await reply(text);
  assert.match(result.text,/Заполнено 2 из 2/);
  const handoff=await applicantStorage(db,encryptionKey).readReadyRequest(request.id,{testOnly:true});
  assert.deepEqual(handoff.applicants.map(p=>p.firstName),['TEST','NEW']);
});

test('intake prepares one matching slot, waits for personal submission and delivers the verified receipt once',async()=>{
  const db=cluster.sql, uid=54871, key=randomBytes(32).toString('base64');
  let messageId=0;
  const send=text=>handleUpdate(db,{message_id:++messageId,from:{id:uid},chat:{id:uid,type:'private'},text},messageId,
    {encryptionKey,testOnly:false});
  let last;
  for(const text of ['/new','Пермь, Самара','Краткосрочная виза','Деловая или профессиональная поездка',
      '01.01.2081','02.01.2081','10:00-12:30','2']) last=await send(text);
  const first={request:last.text.match(/№(\d+)/)[1]};
  const fill=async passport=>{
    let result;
    for (const text of ['Согласен на сохранение','TEST','PERSON','Женский','01.02.2000','Россия',
      passport,'01.01.2090','+79990000000','sample@example.com']) result=await send(text);
    return result;
  };
  assert.match((await fill('01 2345678')).text,/Заполнено 1 из 2/);
  const searches=[], calls=[], delivered=[], notices=[];
  let receipt=null, receiptChecks=0, submitCalls=0;
  const operator={environment:'live', async availableSlots(search,loadApplicants){
    searches.push(search);
    if (search.requestId === first.request) {
      assert.deepEqual((await loadApplicants()).map(p=>p.passport),['012345678','012345679']);
    }
    return offers;
  }, async prepare(data) {
    calls.push(data);
    return {status:'awaiting_user',requestId:data.requestId,slot:{...data.slot},passports:data.applicants.map(p=>p.passport)};
  }, async readConfirmation({requestId,slot:expected}) {
    receiptChecks++;
    assert.equal(requestId,first.request);
    assert.equal(expected.route,'fr_vfs');
    assert.equal(expected.city,'perm');
    assert.equal(expected.time,'12:30');
    return receipt;
  }, async book() {
    submitCalls++;
    throw new Error('Only the applicant can submit');
  }};
  const instant=new Date('2081-01-01T03:00:00Z');
  const slot={route:'fr_vfs',appointmentType:'standard',city:'perm',category:'Краткосрочная виза',
    subcategory:'Красткосрочная виза с деловой или профессиональной целью',date:'2081-01-01',time:'12:30',places:2,
    checkedAt:instant.toISOString()};
  let offers=[slot];
  const document=await PDFDocument.create();document.addPage().drawText('LOCAL TEST ONLY');
  const bytes=Buffer.from(await document.save());
  const options={sql:db,profileKey:encryptionKey,bookingKey:key,operator,now:()=>instant,
    notifyReview:async(...args)=>{notices.push(args);},
    deliver:async(...args)=>{delivered.push(args);}};
  await assert.rejects(runIntake({...options,operator:{...operator,prepare:undefined}}),/оператор/);
  await runIntake(options);
  assert.equal(calls.length,0);
  assert.equal(searches.length,0);
  const hint={city:slot.city,subcategory:slot.subcategory,date:slot.date,checkedAt:'2081-01-01T02:59:00Z'};
  await publishSlot(hint);
  await runIntake(options);
  assert.equal(searches.length,0);
  assert.match((await fill('01 2345679')).text,/Заполнено 2 из 2/);
  await runIntake({...options,operator:{...operator,environment:'sandbox'}});
  offers=[{time:null},{time:'12:31'},{time:'09:59'},{places:1},{city:'omsk'},{date:'2081-01-03'},
    {category:'Национальная виза'},{subcategory:'Другие краткосрочные визы'},{appointmentType:'prime-time'},
    {route:'it_vms'},{requestId:'someone-else'},{checkedAt:'2081-01-01T02:50:00Z'}].map(change=>({...slot,...change}));
  await runIntake(options);
  assert.equal(calls.length,0);
  const search=searches.find(s=>s.requestId===first.request);
  assert.deepEqual([...search.cities],['perm']);
  assert.equal(search.dateTo,slot.date);
  assert.equal(search.people,2);
  assert.equal(search.timeTo,'12:30');
  assert.doesNotMatch(JSON.stringify(search),/passport|example.com|applicants|owner_id/);
  offers=[slot,slot];
  await runIntake(options);
  assert.equal(searches.length,1);
  assert.equal(calls.length,0);
  await publishSlot({...slot,available:false,checkedAt:'2081-01-01T02:59:40Z'});
  await publishSlot({...hint,checkedAt:'2081-01-01T02:59:45Z'});
  offers=[{...slot,checkedAt:'2081-01-01T02:59:30Z'}];
  await runIntake(options);
  assert.equal(calls.length,0);
  offers=[slot,slot];
  await publishSlot({...hint,checkedAt:instant.toISOString()});
  await Promise.all([runIntake(options),runIntake(options)]);
  await runIntake(options);
  assert.equal(calls.length,1);
  assert.equal(calls[0].requestId,first.request);
  assert.equal(calls[0].applicants.length,2);
  assert.equal(calls[0].applicants[0].phoneCountryCode,'7');
  assert.equal(calls[0].applicants[1].passport,'012345679');
  assert.equal(delivered.length,0);
  assert.deepEqual(notices,[[String(uid),{requestId:first.request,city:'perm',date:slot.date,time:'12:30'}]]);
  assert.ok(receiptChecks>0);
  assert.match((await send('/status')).text,/ждёт вашего нажатия\. Пермь, 01\.01\.2081 в 12:30/);
  const searchCount=searches.length;
  const confirmed={status:'confirmed',requestId:first.request,slot,passports:['012345678','012345679'],reference:'TEST-ONLY-01',bytes};
  for (const change of [{requestId:'another-request'},{slot:{...slot,time:'12:00'}},
    {slot:{...slot,subcategory:'Другие краткосрочные визы'}},{passports:['012345678','000000000']},
    {bytes:undefined},{reference:''}]) {
    receipt={...confirmed,...change};
    await runIntake(options);
  }
  assert.equal(delivered.length,0);
  assert.match((await send('/status')).text,/ждёт вашего нажатия/);
  // The applicant has now submitted in VFS. Its receipt becomes available to the read-only adapter.
  receipt=confirmed;
  await Promise.all([runIntake(options),runIntake(options)]);
  await runIntake(options);
  assert.equal(submitCalls,0);
  assert.equal(calls.length,1);
  assert.equal(notices.length,1);
  assert.equal(searches.length,searchCount);
  assert.equal(delivered.length,1);
  assert.equal(delivered[0][0],String(uid));
  assert.deepEqual(Buffer.from(delivered[0][1]),bytes);
  assert.deepEqual(delivered[0][2],{requestId:first.request,reference:'TEST-ONLY-01',city:'perm',date:slot.date,time:slot.time});
  assert.match((await send('/status')).text,/Запись подтверждена VFS/);
});

test('hosted API accepts Pages preflight and rejects foreign origins and oversized input',async()=>{
  const origin='https://danya-cc.github.io';
  const serve=profileHttp(origin, (action,body)=>({action,id:body.id}));
  const url='https://example.test/functions/v1/booking-profile/form';
  const headers={Origin:origin,'Content-Type':'application/json'};
  const options=await serve(new Request(url,{method:'OPTIONS',headers}));
  assert.equal(options.status,204);
  assert.equal(options.headers.get('Access-Control-Allow-Origin'),origin);
  assert.equal((await serve(new Request(url,{headers:{Origin:'https://other.example'}}))).status,403);
  assert.equal((await serve(new Request(url,{method:'POST',headers,body:'a'.repeat(65537)}))).status,413);
  const ok=await serve(new Request(url,{method:'POST',headers,body:'{"id":"sample"}'}));
  assert.deepEqual(await ok.json(),{action:'form',id:'sample'});
});

test('one shared calendar signal wakes the worker, filters all ready requests and allocates each available place once', {timeout:15000}, async()=>{
  const sql=cluster.sql, bookingKey=randomBytes(32).toString('base64');
  const profile=createProfileApi({sql,botToken:token,encryptionKey,hosted:{testOnly:false}});
  async function startRequest(uid,hours='10:00-11:00') {
    let number=0, last;
    for (const text of ['/new','Самара','Краткосрочная виза','Другие краткосрочные визы','01.01.2082','03.01.2082',hours,'1']) {
      last=await handleUpdate(sql,{message_id:++number,from:{id:uid},chat:{id:uid,type:'private'},text},number,{url:'https://forms.example.com/',token});
    }
    const oldLink=formButton({url:'https://forms.example.com/',token},uid,{id:last.text.match(/№(\d+)/)[1],route:'fr_vfs',people:1});
    const grant=new URL(oldLink.web_app.url).searchParams.get('form');
    return () => profile('save',{grant,initData:auth(uid),formVersion:2,consent:true,index:1,values:common});
  }
  const first=await (await startRequest(69001))();
  const second=await (await startRequest(69002))();
  await (await startRequest(69003,'12:00-13:00'))();
  let preparations=0, lookups=0;
  const notices=[];
  const options={sql,bookingKey,profileKey:encryptionKey,now:()=>new Date('2082-01-01T02:04:00Z'),
    operator:{environment:'live',prepare:async data=>{
      preparations++;
      return {status:'awaiting_user',requestId:data.requestId,slot:{...data.slot},passports:data.applicants.map(p=>p.passport)};
    },readConfirmation:async()=>null,availableSlots:async search=>{
      lookups++;
      return [{...signal,route:'fr_vfs',appointmentType:'standard',category:search.category,checkedAt:'2082-01-01T02:01:30Z'}];
    }},
    deliver:async()=>assert.fail('A handoff is not a VFS confirmation'),
    notifyReview:async(owner,details)=>{notices.push([owner,details]);}};
  const signal={city:'samara',subcategory:'Другие краткосрочные визы',date:'2082-01-02',time:'10:30',places:1,checkedAt:'2082-01-01T02:00:00Z'};
  await publishSlot({...signal,testOnly:true});
  await publishSlot({...signal,city:'perm'});
  await publishSlot({...signal,subcategory:'Другие долгосрочные визы'});
  await publishSlot({...signal,checkedAt:'2082-01-01T01:54:00Z'});
  await publishSlot({...signal,date:'2082-01-06'});
  await runIntake(options);
  assert.deepEqual(notices,[]);
  assert.equal(await publishSlot(signal),true);
  assert.equal(await publishSlot(signal),false);
  await Promise.all([runIntake(options),runIntake(options)]);
  assert.deepEqual(notices.map(n=>n[1].requestId),[first.request]);
  await publishSlot({...signal,checkedAt:'2082-01-01T02:01:00Z'});
  await runIntake(options);
  assert.equal(preparations,1);
  assert.equal(lookups,0);
  await publishSlot({...signal,time:null,places:null,checkedAt:'2082-01-01T02:01:30Z'});
  await runIntake(options);
  assert.equal(lookups,2); // Both remaining requests match the day. Only the first includes 10:30.
  assert.equal(preparations,1);
  const controller=new AbortController();
  let wake, ready;
  const started=new Promise(resolve=>{ready=resolve;});
  const notified=new Promise(resolve=>{wake=resolve;});
  const worker=watchIntake({...options,operator:{...options.operator,readConfirmation:async()=>{ready();return null;}},
    notifyReview:async(...args)=>{await options.notifyReview(...args);wake();}},controller.signal);
  let timer;
  const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Missing calendar wakeup')),5500);});
  try {
    await Promise.race([started,worker,deadline]);
    const closed={...signal,available:false,checkedAt:'2082-01-01T02:02:00Z'};
    await publishSlot(closed);
    assert.equal(await publishSlot(signal),false);
    await runIntake(options);
    assert.equal(preparations,1);
    const opening={...signal,places:2,checkedAt:'2082-01-01T02:03:00Z',scope:'shared',route:'fr_vfs',appointmentType:'standard',
      available:true,category:'Краткосрочная виза'};
    await assert.rejects(publishCalendarEvent(sql,'live',{...opening,requestId:first.request},options.now()),/общего календаря/);
    const source={environment:'live',async *events(input){
      assert.deepEqual(Object.keys(input),['signal']);
      yield opening;
    }};
    await consumeCalendar({sql,calendar:source,signal:controller.signal,environment:'live',now:options.now});
    await Promise.race([notified,worker,deadline]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    await worker;
  }
  assert.deepEqual(notices.map(n=>n[0]),['69001','69002']);
  assert.deepEqual(notices.map(n=>n[1].requestId),[first.request,second.request]);
  assert.equal(preparations,2);
  const [permissions]=await sql`select has_table_privilege('anon','booking_intake.france_calendar_candidates','select') as readable,
    has_function_privilege('authenticated','booking_intake.record_france_slot(boolean,text,integer,date,time,integer,boolean,timestamptz)','execute') as writable`;
  assert.deepEqual({...permissions},{readable:false,writable:false});
});
test('legacy French drafts resume and discontinued routes cannot be submitted',async()=>{
  const db=cluster.sql;
  for(const [uid,draft] of [[401,{step:'region'}],[402,{step:'people',route:'de_visametric'}],[403,{step:'from',cities:['ekb']}]]) {
    let id=0;
    const send=text=>handleUpdate(db,{message_id:++id,from:{id:uid},chat:{type:'private',id:uid},text},id);
    await db`insert into booking_intake.dialogs(owner_id,draft) values (${uid},${db.json(draft)})`;
    if(uid!==403){
      assert.match((await send('1')).text,/В каком городе/);
      await send('Екатеринбург');
    }
    await send('Национальная виза');
    await send('Другие долгосрочные визы');
    for(const t of ['01.01.2079','01.01.2079','Любое время','1']) await send(t);
    const rows=await db`select route,cities from booking_intake.requests where owner_id=${uid}`;
    assert.equal(rows.length,1);
    assert.equal(rows[0].route,'fr_vfs');
    assert.deepEqual([...rows[0].cities],['ekb']);
  }
  assert.equal(formButton({},owner,{}),null);
});
