import {existsSync, openSync} from "node:fs";
import {execFileSync, spawn} from "node:child_process";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {capturePilotToken} from "./vfs_pilot_token.mjs";

const checkOnly = process.argv.includes("--check-only");
const folder = join(process.env.LOCALAPPDATA, ".europe-unlocked-test", "vfs");
const powershell = join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");

function readProtected(name) {
  return execFileSync(powershell, ["-NoProfile","-NonInteractive","-Command",
    "$ErrorActionPreference='Stop'; Import-Module ([IO.Path]::Combine($PSHOME,'Modules','Microsoft.PowerShell.Security','Microsoft.PowerShell.Security.psd1')); $encoded=[IO.File]::ReadAllText($env:EUROPE_PILOT_VALUE_FILE); $secret=ConvertTo-SecureString -String $encoded; [Console]::Write([Net.NetworkCredential]::new('', $secret).Password)"
  ], {encoding:"utf8",windowsHide:true,timeout:10000,env:{...process.env,EUROPE_PILOT_VALUE_FILE:join(folder,name)}}).trim();
}


try {
  if (!checkOnly && !existsSync(join(folder,"pilot-telegram.dpapi"))) {
    if (!await capturePilotToken(folder,powershell)) throw Error("Token unavailable");
  }
  const args = [fileURLToPath(new URL("./run.mjs",import.meta.url)),"--prepare-queue","--vfs","--pilot"];
  if (checkOnly) args.push("--check-only");
  const dbUrl = new URL(readProtected("pilot-database.dpapi"));
  if (dbUrl.username !== "booking_vfs_pilot.glhdadrnivtjmtpyahem" || !dbUrl.hostname.endsWith(".pooler.supabase.com")) {
    throw new Error("Wrong test database");
  }
  const child = spawn(process.execPath,args,{stdio:"inherit",windowsHide:true,env:{...process.env,
    BOOKING_DATABASE_URL:dbUrl.href,
    TEST_VFS_MANUAL_LOGIN:process.env.TEST_VFS_MANUAL_LOGIN ?? "1",
    VFS_STATE_DIR:folder,
    BOOKING_INTAKE_BOT_TOKEN:checkOnly ? "probe-without-notifications" : readProtected("pilot-telegram.dpapi"),
    VFS_PILOT_CA_FILE:join(folder,"supabase-ca.crt"),
    VFS_PILOT_TELEGRAM_WINDOWS:"1",
  }});
  child.on("error",()=>{console.error("Не удалось запустить пробный обработчик.");process.exitCode=1});
  child.on("exit",code=>{process.exitCode=code ?? 1;});
  process.once("SIGINT",()=>child.kill());
  process.once("SIGTERM",()=>child.kill());
} catch {
  console.error("Защищённое подключение или токен Telegram пока недоступны.");
  process.exitCode=1;
}
