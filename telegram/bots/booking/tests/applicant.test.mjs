import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomBytes,createHmac} from 'node:crypto';
import {temporaryPostgres} from './store-postgres.mjs';
import {applicantServer,applicantStorage} from '../applicant/server.mjs';
import {fieldsFor,validate} from '../applicant/fields.mjs';
import {formButton} from '../../../../supabase/functions/booking-telegram/launch.mjs';
import {handleUpdate} from '../../../../supabase/functions/booking-telegram/flow.mjs';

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
  for (const path of ['../../../../supabase/migrations/20261201000200_booking_intake.sql','../../../../supabase/migrations/20261204000100_intake_routes.sql','../../../../supabase/migrations/20261207125056_france_visa_options.sql','../applicant/schema.sql'])
    await cluster.sql.unsafe(await readFile(new URL(path,import.meta.url),'utf8'));
  server=applicantServer({sql:cluster.sql,botToken:token,encryptionKey});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{if(server)await new Promise(resolve=>server.close(resolve));await cluster?.close();});
test('real Telegram flow to private form, group, retries, encrypted rows and access checks',async()=>{
  let id=0;
  const send=text=>handleUpdate(cluster.sql,{message_id:++id,from:{id:owner},chat:{id:owner,type:'private'},text},id,{url:'https://forms.example.com/',token});
  let result;
  for (const text of ['/new','Москва','Краткосрочная виза','Другие краткосрочные визы','01.01.2079','02.01.2079','Любое время','2']) result=await send(text);
  const grant=new URL(result.reply_markup.inline_keyboard[0][0].web_app.url).searchParams.get('form');
  const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({grant,initData:auth(owner),...body})});
  assert.equal((await post('/form',{initData:auth(owner+1)})).status,403);
  assert.equal((await post('/form',{initData:'fake'})).status,401);
  assert.equal((await post('/form',{grant:grant.replace('fr_vfs','it_almaviva')})).status,403);
  const data=await (await post('/form',{})).json();
  assert.equal(data.saved,0);assert.equal(data.people,2);
  const body={index:1,consent:true,formVersion:2,values};
  const db=applicantStorage(cluster.sql,encryptionKey);
  const form={request:data.request,route:'fr_vfs',people:2};
  assert.equal((await post('/save',{...body,formVersion:1})).status,409);
  assert.equal((await post('/save',{...body,consent:false})).status,400);
  assert.equal((await post('/save',{...body,index:2})).status,409);
  const results=await Promise.all([post('/save',body),post('/save',body)]);
  assert.deepEqual(results.map(r=>r.status),[200,200]);
  await assert.rejects(db.readForBooking(form,owner),{status:409});
  assert.equal((await post('/save',{...body,index:2})).status,409);
  assert.equal((await post('/save',{...body,index:2,values:{...values,passport:'01 2345679'}})).status,200);
  assert.equal((await (await post('/form',{})).json()).saved,2);
  const rows=await cluster.sql`select encrypted_data from applicant_intake.forms`;
  assert.equal(rows.length,2);
  const applicants=await db.readForBooking(form,owner);
  assert.deepEqual(applicants[0],{...values,passport:'012345678'});
  assert.equal(applicants[1].passport,'012345679');
  await assert.rejects(db.readForBooking(form,owner+1),{status:409});
  await assert.rejects(db.readForBooking({...form,route:'de_visametric'},owner),{status:409});
  for (const row of rows) assert.equal(row.encrypted_data.includes(Buffer.from('012345678')),false);
  assert.ok((await send('/status')).reply_markup.inline_keyboard.length);
});
test('provider fields and invalid dates, shared booking identity, no credential fields',()=>{
  for(const route of ['fr_vfs','de_visametric','it_vms','it_almaviva']){
    const fields=fieldsFor(route);
    const keys=fields.map(field=>field.key);
    for(const key of ['russianName','firstName','lastName','passport','expiresOn','sex','birthDate','nationality','phone','email']){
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
