import { logFailure } from "./worker_runtime.mjs";

// A session advisory lock belongs to exactly one backend. Never return a
// disconnected reserved socket to the queue pool or reacquire mid-visit.
export async function withPrepareLock(openAccount, signal, work, intervalMs = 20_000) {
  const lost = new AbortController();
  const active = AbortSignal.any([signal, lost.signal]);
  let timer, heartbeat, backend, finished = false;
  function fail(code) {
    if (finished || active.aborted) return;
    const error = Object.assign(new Error("Preparation lock lost"), { code });
    logFailure("Соединение блокировки VFS потеряно.", error);
    lost.abort(error);
  }
  const account = openAccount({
    max: 1, max_lifetime: null, idle_timeout: null, prepare: false,
    onclose: () => fail("LOCK_DISCONNECTED"),
  });
  async function check() {
    const deadline = setTimeout(() => fail("LOCK_TIMEOUT"), 12_000);
    try {
      const [row] = await account`select exists (
        select 1 from pg_locks where pid=pg_backend_pid() and pid=${backend}
          and locktype='advisory' and classid=821706 and objid=1 and objsubid=2 and granted
      ) as held`;
      if (!row.held) fail("LOCK_LOST");
    } catch {
      fail("LOCK_CHECK_FAILED");
    } finally {
      clearTimeout(deadline);
    }
  }
  try {
    const [lock] = await account`select pg_backend_pid() as pid, pg_try_advisory_lock(821706,1) as acquired`;
    if (!lock.acquired) return;
    backend = lock.pid;
    if (active.aborted) return;
    timer = setInterval(() => {
      if (!heartbeat && !active.aborted) heartbeat = check().finally(() => { heartbeat = undefined; });
    }, intervalMs);
    await work(active);
  } finally {
    finished = true;
    clearInterval(timer);
    let deadline;
    try {
      if (backend && !lost.signal.aborted) {
        // A stale network socket must not stall the queue on shutdown.
        await Promise.race([
          account`select pg_advisory_unlock(821706,1) where pg_backend_pid()=${backend}`,
          new Promise((_,reject) => {
            deadline = setTimeout(() => reject(Object.assign(new Error(), {code:"LOCK_RELEASE_TIMEOUT"})), 5000);
          }),
        ]);
      }
    } finally {
      clearTimeout(deadline);
      await account.end({timeout: 2});
    }
  }
}
