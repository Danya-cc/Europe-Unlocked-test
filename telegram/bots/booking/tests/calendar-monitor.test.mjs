import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {temporaryPostgres} from './store-postgres.mjs';
import {calendarCommand} from '../../../../supabase/functions/booking-telegram/calendar-command.mjs';
import {readSource, checkCalendar, deliverAlert} from '../../../../supabase/functions/france-calendar-monitor/worker.mjs';

test('only an explicit block code starts a two-hour pause', async () => {
  const report = (status,data) => readSource('https://example.org/export', () => Response.json(data,{status}));
  assert.deepEqual(await report(429,{error:{code:429201}}),{kind:'blocked'});
  await assert.rejects(report(429,{}));
  await assert.rejects(report(403,{}));
  assert.deepEqual(await readSource(''),{kind:'missing_source'});
});

test('commands, independent polling, persistent pause and retried owner alert', async () => {
  const cluster = await temporaryPostgres();
  const sql = cluster.sql;
  try {
    await sql.unsafe(`create schema vfs_owner_auth;
      create table vfs_owner_auth.login_command (singleton boolean, owner_id bigint);
      insert into vfs_owner_auth.login_command values(true,17);
      create role booking_calendar_publisher; create schema booking_calendar;
      create schema cron;
      create table cron.job(jobid bigint generated always as identity, jobname text primary key, active boolean default true);
      create function cron.schedule(text,text,text) returns bigint language sql as $$
        insert into cron.job(jobname) values ($1) returning jobid
      $$;
      create function cron.alter_job(bigint, active boolean) returns void language sql as $$
        update cron.job set active = $2 where jobid = $1
      $$`);
    const dir = new URL('../../../../supabase/migrations/',import.meta.url);
    const file = readdirSync(dir).find(name => name.endsWith('_france_calendar_monitor.sql'));
    await sql.unsafe(readFileSync(new URL(file,dir),'utf8'));
    const [job] = await sql`select active from cron.job where jobname='booking-france-calendar'`;
    assert.equal(job.active, false, 'test deployment must not start polling automatically');
    const command = (action,id=17) => calendarCommand(sql,id,'monitor_'+action,Math.floor(Date.now()/1000));
    assert.match((await command('start',18)).text,/владельцу/);
    assert.match((await command('status')).text,/выключен/);
    assert.match((await command('start')).text,/включён/);
    await checkCalendar(sql, () => readSource(''));
    assert.match((await command('status')).text,/не подключён/);
    await sql`update booking_calendar.monitor set next_check=now()`;
    await checkCalendar(sql, () => ({kind:'ok',exports:[]}));
    assert.match((await command('status')).text,/Последняя успешная/);
    await sql`update booking_calendar.monitor set next_check=now()`;
    let polls=0;
    const tick = () => checkCalendar(sql,() => { polls++; return {kind:'blocked'}; });
    await Promise.all([tick(),tick()]);
    assert.equal(polls,1);
    await command('stop'); await command('start');
    await tick(); assert.equal(polls,1);
    assert.match((await command('status')).text,/Блокировка VFS до/);
    assert.equal((await sql`select blocked_until between now()+interval '119 min' and now()+interval '121 min' as ok from booking_calendar.monitor`)[0].ok,true);
    await deliverAlert(sql,() => {throw Error('offline')});
    await command('stop');
    await sql`update booking_calendar.block_alerts set retry_at=now()`;
    let sent=0;
    const notify = (owner,text) => {assert.equal(owner,'17'); assert.match(text,/429201/); sent++};
    await Promise.all([deliverAlert(sql,notify),deliverAlert(sql,notify)]);
    assert.equal(sent,1);
    await sql`update booking_calendar.monitor set blocked_until=now()-interval '1 sec'`;
    await tick(); assert.equal(polls,1);
    await command('start'); await tick(); assert.equal(polls,2);
  } finally { await cluster.close(); }
});
