import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { readVaultConnection } from "./vfs_auth.mjs";
import { openEdgeLogin } from "./open_edge_login.mjs";
import { logFailure } from "./worker_runtime.mjs";

async function listen() {
  const connection = await readVaultConnection("");
  let sql;
  let token = randomUUID();
  let result;
  for (;;) {
    let deadline;
    try {
      sql ??= postgres(connection.uri, {
        ssl: connection.ssl, max: 1, prepare: false, connect_timeout: 8, keep_alive: 5,
        connection: { application_name: "europe-unlocked-test-vfs-login-listener" }, onnotice() {},
      });
      // connect_timeout only covers opening a socket. A VPN change can strand an existing query.
      const query = result
        ? sql`select vfs_owner_auth.finish_login(${result.id}, ${result.ok})`
        : sql`select vfs_owner_auth.claim_login(${token}::uuid) as id`;
      const [job] = await Promise.race([query, new Promise((_, reject) => {
        deadline = setTimeout(() => reject(Object.assign(new Error(), {code:"QUEUE_TIMEOUT"})), 15_000);
      })]);
      clearTimeout(deadline);
      if (result) {
        result = undefined;
        continue;
      }
      token = randomUUID();
      if (job.id !== null) {
        result = {id: job.id, ok: false};
        try {
          await openEdgeLogin();
          result.ok = true;
        } catch (error) {
          logFailure("Не удалось запустить Edge.", error);
        }
        continue;
      }
    } catch (error) {
      clearTimeout(deadline);
      logFailure("Подключение к очереди входа временно недоступно.", error);
      if (sql) await sql.end({ timeout: 0 }).catch(() => {});
      sql = undefined;
    }
    await delay(5_000);
  }
}

listen().catch(error => {
  logFailure("Обработчик команды входа завершился.", error);
  process.exitCode = 1;
});
