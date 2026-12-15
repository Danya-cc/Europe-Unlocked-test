import {createServer} from "node:http";
import {randomBytes} from "node:crypto";
import {execFileSync} from "node:child_process";
import {writeFile,unlink} from "node:fs/promises";
import {join} from "node:path";
import {windowsTelegramRequest} from "./vfs_pilot_telegram.mjs";

export async function capturePilotToken(folder,powershell) {
  const target=join(folder,"pilot-telegram.dpapi");
  const indicator=join(folder,"pilot-token-url.txt");
  const urlPath="/"+randomBytes(24).toString("hex");
  const page=(note,done=false)=>`<!doctype html><html lang="ru"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Europe Unlocked · Telegram</title>
  <style>body{margin:10vh auto;padding:24px;max-width:560px;font:18px system-ui;color:#182635}input,button{font:inherit;padding:9px;margin:8px 0}input{box-sizing:border-box;width:100%}label{display:block}</style>
  <h1>Europe Unlocked</h1><p>${note}</p>${done ? "" :
    '<form method="post"><label for="token">Токен @Europe_Unlocked_test_bot</label><input id="token" name="token" type="password" autocomplete="off" required autofocus maxlength="180"><button type="submit">Проверить и сохранить</button></form>'}</html>`;
  // Preserve Origin on same-origin form POSTs without sending the setup URL to other sites.
  const headers={"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"same-origin",
    "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"};
  let origin,done,timer,saving=false;
  const entered=new Promise(resolve=>{done=resolve;});
  const server=createServer(async (req,res)=>{
    if (!origin || req.url!==urlPath || req.headers.host!==new URL(origin).host) {
      res.writeHead(404,headers).end();return;
    }
    if (req.method==="GET") {
      res.writeHead(200,headers).end(page("Токен будет проверен Telegram и сохранён под защитой Windows."));return;
    }
    if (req.method!=="POST" || req.headers.origin!==origin || saving) {res.writeHead(403,headers).end();return;}
    saving=true;
    let failure = "Токен не сохранён. Проверьте формат и повторите.";
    try {
      const chunks=[];
      let size=0;
      for await (const chunk of req) {
        size+=chunk.length;
        if(size>1024)throw Error();
        chunks.push(chunk);
      }
      const token=new URLSearchParams(Buffer.concat(chunks).toString("utf8")).get("token")?.trim();
      if(!/^[0-9]+:[A-Za-z0-9_-]{25,}$/.test(token||""))throw Error();
      failure = "Не удалось связаться с Telegram. Токен не сохранён.";
      const response=await windowsTelegramRequest("https://api.telegram.org/bot"+token+"/getMe",{
        method:"POST",signal:AbortSignal.timeout(24000),
      });
      if (response.status === 401 || response.status === 404) {
        failure = "Telegram отклонил токен. Скопируйте действующий токен из BotFather.";
        throw Error();
      }
      const data=await response.json();
      if(!response.ok || data?.ok!==true)throw Error();
      if(data?.result?.username?.toLowerCase()!=="europe_unlocked_test_bot") {
        failure = "Этот токен принадлежит другому боту. Нужен токен @Europe_Unlocked_test_bot.";
        throw Error();
      }
      failure = "Telegram подтвердил токен, но Windows не смог его сохранить.";
      execFileSync(powershell,["-NoProfile","-NonInteractive","-Command",
        "$ErrorActionPreference='Stop'; Import-Module ([IO.Path]::Combine($PSHOME,'Modules','Microsoft.PowerShell.Security','Microsoft.PowerShell.Security.psd1')); $secret=ConvertTo-SecureString -String $env:EUROPE_PILOT_TOKEN_VALUE -AsPlainText -Force; [IO.File]::WriteAllText($env:EUROPE_PILOT_TOKEN_FILE, ($secret | ConvertFrom-SecureString))"
      ],{windowsHide:true,timeout:10000,stdio:"pipe",env:{...process.env,EUROPE_PILOT_TOKEN_VALUE:token,EUROPE_PILOT_TOKEN_FILE:target}});
      res.writeHead(200,headers).end(page("Токен проверен. Обработчик запускается. Эту вкладку можно закрыть.",true));
      done(true);
    } catch {
      if(!res.headersSent)res.writeHead(200,headers).end(page(failure));
      saving=false;
    }
  });
  try {
    await new Promise((resolve,reject)=>server.once("error",reject).listen(0,"127.0.0.1",resolve));
    origin="http://127.0.0.1:"+server.address().port;
    await writeFile(indicator,origin+urlPath,{mode:0o600});
    timer=setTimeout(()=>done(false),15*60000);
    return await entered;
  } finally {
    clearTimeout(timer);
    server.close();
    await unlink(indicator).catch(error=>{if(error.code!=="ENOENT")throw error;});
  }
}
