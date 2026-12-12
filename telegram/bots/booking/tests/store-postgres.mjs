import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import postgres from "postgres";

function binaries() {
  if (process.env.BOOKING_TEST_PG_BIN) return process.env.BOOKING_TEST_PG_BIN;
  const win = join(process.env.ProgramFiles || "C:/Program Files", "PostgreSQL", "17", "bin");
  if (process.platform === "win32" && existsSync(join(win, "initdb.exe"))) return win;
  return execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  return port;
}

// Always owns its loopback-only cluster. Environment database credentials are never used.
export async function temporaryPostgres() {
  const bin = binaries();
  const port = await freePort();
  const base = resolve(tmpdir());
  const dir = mkdtempSync(join(base, "booking-store-test-"));
  const data = join(dir, "data");
  const log = join(dir, "postgres.log");
  const password = randomBytes(32).toString("hex");
  const user = "booking_test";
  function run(tool, args) {
    const file = join(bin, tool + (process.platform === "win32" ? ".exe" : ""));
    return execFileSync(file, args, { stdio: tool === "pg_ctl" ? "ignore" : ["ignore", "pipe", "pipe"], windowsHide: true, timeout: 60000 });
  }
  let started = false;
  let sql;
  async function close() {
    if (sql) await sql.end({ timeout: 3 });
    if (started || existsSync(join(data, "postmaster.pid"))) run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
    if (dirname(dir) === base && basename(dir).startsWith("booking-store-test-")) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
    }
  }
  try {
    const pwfile = join(dir, "initdb-password");
    writeFileSync(pwfile, password, { mode: 0o600, flag: "wx" });
    run("initdb", ["-D", data, "-U", user, "-A", "scram-sha-256", "--pwfile", pwfile, "--encoding=UTF8", "--locale=C", "--no-sync"]);
    unlinkSync(pwfile);
    run("pg_ctl", ["-D", data, "-l", log, "-o", `-h 127.0.0.1 -p ${port} -c unix_socket_directories=`, "-w", "start"]);
    started = true;
    const connect = options => postgres({ host: "127.0.0.1", port, database: "postgres", username: user, password, max: 6, onnotice() {}, ...options });
    sql = connect();
    await sql.unsafe("create role anon; create role authenticated; create schema posting");
    const migrations = new URL("../../../../supabase/migrations/", import.meta.url);
    for (const filename of ["20261130152313_dates_catalog_and_cards.sql", "20261207144250_private_booking.sql"]) {
      await sql.unsafe(readFileSync(new URL(filename, migrations), "utf8"));
    }
    return { sql, close, port, connect };
  } catch (err) {
    const detail = !started && existsSync(log) ? readFileSync(log, "utf8").slice(-2000) : "";
    await close();
    if (detail) throw new Error(detail, { cause: err });
    throw err;
  }
}
