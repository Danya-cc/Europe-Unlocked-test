import {createHash,createHmac,pbkdf2Sync,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';

const base = new URL(process.env.BOOKING_DATABASE_URL);
if (base.username !== 'booking_vfs_owner_login.glhdadrnivtjmtpyahem') throw Error('Known login connection required');
if (base.protocol !== 'postgresql:' || !base.hostname.endsWith('.pooler.supabase.com')) throw Error('Expected Supabase pooler');
const password = randomBytes(32).toString('base64url');
base.username = base.username.replace(/^booking_vfs_owner_login/, 'booking_vfs_pilot');
base.password = password;
const script = `
  $ErrorActionPreference='Stop'
  Import-Module ([IO.Path]::Combine($PSHOME,'Modules','Microsoft.PowerShell.Security','Microsoft.PowerShell.Security.psd1'))
  $folder = Join-Path $env:LOCALAPPDATA '.europe-unlocked-test\\vfs'
  $target = Join-Path $folder 'pilot-database.dpapi'
  $secret = ConvertTo-SecureString -String $env:EUROPE_PILOT_DB_VALUE -AsPlainText -Force
  [IO.File]::WriteAllText($target, ($secret | ConvertFrom-SecureString))
`;
execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoProfile','-NonInteractive','-Command',script], {
    windowsHide:true, stdio:'pipe', env:{...process.env,EUROPE_PILOT_DB_VALUE:base.href},
  });
const salt = randomBytes(16);
const rounds = 4096;
const salted = pbkdf2Sync(password,salt,rounds,32,'sha256');
const clientKey = createHmac('sha256',salted).update('Client Key').digest();
const storedKey = createHash('sha256').update(clientKey).digest('base64');
const serverKey = createHmac('sha256',salted).update('Server Key').digest('base64');
console.log('SCRAM-SHA-256$'+rounds+':'+salt.toString('base64')+'$'+storedKey+':'+serverKey);
