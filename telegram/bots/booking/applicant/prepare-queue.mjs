import { setTimeout as delay } from "node:timers/promises";
import { intakeDispatcher } from "./dispatch.mjs";
import { logFailure } from "./worker_runtime.mjs";

export async function watchPrepareQueue(options, owner, signal) {
  const {sql, operator, notifyReview} = options;
  while (!signal.aborted) {
    try {
      const [pending] = await sql`select 1 from vfs_owner_auth.prepare_command
        where singleton and owner_id=${owner} and status='pending' and changed_at > now()-interval '2 minutes'`;
      if (pending) await runPendingPreparation({sql, operator, options, notifyReview, owner, signal});
    } catch (error) {
      if (!signal.aborted) logFailure("Проверка очереди подготовки не удалась.", error);
    }
    await delay(2000,undefined,{signal}).catch(error => {
      if (!signal.aborted) throw error;
    });
  }
}

async function runPendingPreparation({sql, operator, options, notifyReview, owner, signal}) {
  const account = await sql.reserve();
  try {
    const [lock] = await account`select pg_try_advisory_lock(821706,1) as acquired`;
    if (!lock.acquired) return;
    try {
      if (signal.aborted) return;
      const [job] = await sql`update vfs_owner_auth.prepare_command set status='running', changed_at=now()
        where singleton and owner_id=${owner} and status='pending' and changed_at > now()-interval '2 minutes'
        returning update_id,request_id::text,city`;
      if (!job) return;
      let status = 'failed';
      try {
        let delivered = false;
        const dispatcher = intakeDispatcher({...options,
          notifyReview: async (...args) => { await notifyReview(...args); delivered = true; }});
        const result = await dispatcher.inspectRequest(job.request_id,job.city,undefined,owner);
        if (result === 'needs_action') status = delivered ? 'ready' : 'review_check';
        else if (result === 'uncertain') status = 'review_check';
        else if (result === 'no_match' || result === 'unavailable' || result === 'searching') status = 'unavailable';
        else if (result === 'ineligible') status = 'ineligible';
      } catch (error) {
        logFailure("Подготовка заявки прервана.",error);
      }
      await sql`update vfs_owner_auth.prepare_command set status=${status}, changed_at=now()
        where singleton and owner_id=${owner} and update_id=${job.update_id} and status='running'`;
      if (['ready','review_check'].includes(status)) {
        if (signal.aborted) await operator.close();
        else await operator.waitForOwner();
      }
    } finally {
      await account`select pg_advisory_unlock(821706,1)`;
    }
  } finally {
    account.release();
  }
}
