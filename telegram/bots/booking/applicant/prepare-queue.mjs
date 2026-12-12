import { setTimeout as delay } from "node:timers/promises";
import { intakeDispatcher } from "./dispatch.mjs";
import { withPrepareLock } from "./prepare-lock.mjs";
import { logFailure, pilotEvent } from "./worker_runtime.mjs";

export async function watchPrepareQueue(options, owner, signal) {
  const {sql, openAccount} = options;
  let listening = false;
  while (!signal.aborted) {
    try {
      const [pending] = await sql`select 1 from vfs_owner_auth.prepare_command
        where singleton and owner_id=${owner} and status='pending' and changed_at > now()-interval '2 minutes'`;
      if (!listening) pilotEvent("QUEUE_CONNECTED");
      listening = true;
      if (pending) await withPrepareLock(openAccount, signal,
        active => runPendingPreparation(options, owner, active));
    } catch (error) {
      listening = false;
      if (!signal.aborted) logFailure("Проверка очереди подготовки не удалась.", error);
    }
    await delay(2000,undefined,{signal}).catch(error => {
      if (!signal.aborted) throw error;
    });
  }
}

async function runPendingPreparation(options, owner, signal) {
  const {sql, operator, notifyReview} = options;
  const [job] = await sql`update vfs_owner_auth.prepare_command set status='running', changed_at=now()
    where singleton and owner_id=${owner} and status='pending' and changed_at > now()-interval '2 minutes'
    returning update_id,request_id::text,city`;
  if (!job) return;
  pilotEvent("CLAIMED");
  let status = "failed";
  try {
    signal.throwIfAborted();
    let delivered = false;
    const dispatcher = intakeDispatcher({...options,
      operator: {...operator, inspectVisit: details => {
        signal.throwIfAborted();
        return operator.inspectVisitWithLogin(details, signal);
      }},
      notifyReview: async (...args) => { await notifyReview(...args); delivered = true; }});
    const result = await dispatcher.inspectRequest(job.request_id,job.city,undefined,owner);
    if (result === "needs_action") status = delivered ? "ready" : "review_check";
    else if (result === "uncertain") status = "review_check";
    else if (["no_match","unavailable","searching"].includes(result) || result?.status === "unavailable") status = "unavailable";
    else if (result === "ineligible") status = "ineligible";
    else pilotEvent(result === "busy" ? "OPERATOR_BUSY" : "UNEXPECTED_RESULT");
  } catch (error) {
    logFailure("Подготовка заявки прервана.", signal.aborted ? signal.reason : error);
  }
  // Write the disposition on the independent queue pool even after loss of the lock.
  const updated = await sql`update vfs_owner_auth.prepare_command set status=${status}, changed_at=now()
    where singleton and owner_id=${owner} and update_id=${job.update_id} and status='running'`;
  if (!updated.count) {
    pilotEvent("SUPERSEDED");
    await operator.close?.();
    return;
  }
  pilotEvent(status.toUpperCase());
  if (["ready","review_check"].includes(status)) {
    if (signal.aborted) await operator.close();
    else await operator.waitForOwner();
  }
}
