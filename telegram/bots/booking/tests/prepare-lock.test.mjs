import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';
import {temporaryPostgres} from './store-postgres.mjs';
import {withPrepareLock} from '../applicant/prepare-lock.mjs';
import {pilotErrorCode} from '../applicant/worker_runtime.mjs';

let db;
before(async()=>{db=await temporaryPostgres();});
after(async()=>{await db?.close();});

async function currentLock() {
  const [row]=await db.sql`select pid from pg_locks where locktype='advisory'
    and classid=821706 and objid=1 and objsubid=2 and granted`;
  return row?.pid;
}

test('the same backend retains the cabinet through multiple idle timeouts', async()=>{
  const open=opts=>db.connect({...opts,connection:{idle_session_timeout:'900ms'}});
  const signal=new AbortController().signal;
  await withPrepareLock(open,signal,async active=>{
    const pid=await currentLock();
    assert.ok(pid);
    await delay(2200);
    assert.equal(active.aborted,false);
    assert.equal(await currentLock(),pid);
    await withPrepareLock(open,signal,async()=>assert.fail('second operator started'));
    assert.equal(await currentLock(),pid);
  },100);
  assert.equal(await currentLock(),undefined);
});

test('backend termination aborts the visit and the next command can acquire a new lock',async()=>{
  const signal=new AbortController().signal;
  let calls=0;
  await withPrepareLock(db.connect,signal,async active=>{
    calls++;
    const pid=await currentLock();
    const stopped=once(active,'abort',{signal:AbortSignal.timeout(4000)});
    await db.sql`select pg_terminate_backend(${pid})`;
    await stopped;
    assert.match(active.reason.code,/^LOCK_/);
  },100);
  assert.equal(calls,1);
  assert.equal(await currentLock(),undefined);
  await withPrepareLock(db.connect,signal,async active=>{
    calls++;
    assert.equal(active.aborted,false);
    assert.ok(await currentLock());
  });
  assert.equal(calls,2);
});

test('a database error or a browser close only yields a diagnostic code',()=>{
  assert.equal(pilotErrorCode({code:'57P05',message:'private'}),'57P05');
  assert.equal(pilotErrorCode(new Error('Target page, context or browser has been closed')),'BROWSER_CLOSED');
  assert.equal(pilotErrorCode({name:'TimeoutError',message:'private'}),'TIMEOUT');
  assert.equal(pilotErrorCode({code:'012345678',name:'private',message:'private'}),'ERROR');
});
