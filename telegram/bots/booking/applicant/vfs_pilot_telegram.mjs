import {execFile} from "node:child_process";
import {join} from "node:path";

const methods = new Set(["getMe", "sendPhoto"]);
const command = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$request = @{Uri=$env:EUROPE_TELEGRAM_URL; Method='Post'; UseBasicParsing=$true; TimeoutSec=18; MaximumRedirection=0}
if ($env:EUROPE_TELEGRAM_CONTENT_TYPE) {
  $buffer = New-Object IO.MemoryStream
  [Console]::OpenStandardInput().CopyTo($buffer)
  $request.ContentType = $env:EUROPE_TELEGRAM_CONTENT_TYPE
  $request.Body = $buffer.ToArray()
  $buffer.Dispose()
}
try {
  $reply = Invoke-WebRequest @request
  $response = @{status=[int]$reply.StatusCode; body=[string]$reply.Content}
} catch {
  $reply = $_.Exception.Response
  if (-not $reply) { exit 2 }
  $reader = New-Object IO.StreamReader($reply.GetResponseStream())
  try { $response = @{status=[int]$reply.StatusCode; body=$reader.ReadToEnd()} }
  finally { $reader.Dispose() }
}
[Console]::Write(($response | ConvertTo-Json -Compress))
`;

export async function windowsTelegramRequest(address, options = {}) {
  const url = new URL(address);
  const match = /^\/bot[0-9]+:[A-Za-z0-9_-]+\/([A-Za-z]+)$/.exec(url.pathname);
  if (url.origin !== "https://api.telegram.org" || url.username || url.password || url.search ||
      url.hash || !methods.has(match?.[1]) || options.method !== "POST") {
    throw new TypeError("Недопустимый запрос Telegram.");
  }
  const request = new Request(url, {method:"POST", body:options.body});
  const contentType = request.headers.get("content-type") ?? "";
  const bytes = Buffer.from(await request.arrayBuffer());
  const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const output = await new Promise((resolve,reject) => {
    const child = execFile(powershell, ["-NoProfile","-NonInteractive","-Command",command], {
      encoding:"utf8", windowsHide:true, timeout:22000, maxBuffer:256*1024, signal:options.signal,
      env:{...process.env,EUROPE_TELEGRAM_URL:url.href,EUROPE_TELEGRAM_CONTENT_TYPE:contentType},
    }, (error,stdout) => error ? reject(new Error("Telegram недоступен из Windows.")) : resolve(stdout));
    child.stdin.on("error",()=>{});
    child.stdin.end(bytes);
  });
  const {status,body} = JSON.parse(output);
  return new Response(body, {status, headers:{"Content-Type":"application/json"}});
}
