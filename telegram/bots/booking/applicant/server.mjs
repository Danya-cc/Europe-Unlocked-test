import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import postgres from 'postgres';
import {createProfileApi} from './api.mjs';
export {applicantStorage} from './api.mjs';

export function applicantServer({sql,botToken,encryptionKey,now=Date.now,hosted=null}) {
  const handleProfile = createProfileApi({sql,botToken,encryptionKey,now,hosted});
  return createServer(async (req,res)=>{
    const path=(req.url || '').split('?')[0];
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' https://telegram.org/js/telegram-web-app.js; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://*.web.telegram.org");
    function json(status,data) {
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(data));
    }
    try {
      const files={'/':['index.html','text/html'],'/profile.js':['profile.js','text/javascript'],'/profile.css':['profile.css','text/css']};
      if (req.method==='GET' && Object.hasOwn(files,path)) {
        const [name,type]=files[path]; const file=await readFile(new URL(name,import.meta.url));
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'}); return res.end(file);
      }
      if (req.method!=='POST' || !['/form','/save'].includes(path)) return json(404,{error:'Страница не найдена.'});
      if (req.headers['content-type']?.split(';')[0]!=='application/json') return json(415,{error:'Ожидается JSON.'});
      const chunks=[];let size=0;
      for await (const chunk of req) {
        size+=chunk.length;
        if (size>65536) return json(413,{error:'Анкета слишком большая.'});
        chunks.push(chunk);
      }
      let body;
      try {body=JSON.parse(Buffer.concat(chunks).toString());} catch {return json(400,{error:'Некорректная форма.'});}
      return json(200,await handleProfile(path.slice(1),body));
    } catch(error) {
      json(error.status || 503,{error:error.status ? error.message : 'Хранилище временно недоступно. Попробуйте ещё раз.'});
    }
  });
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const url=process.env.BOOKING_PROFILE_DATABASE_URL;
  if (!url) throw Error('Set BOOKING_PROFILE_DATABASE_URL');
  const sql=postgres(url,{max:4,prepare:false,onnotice(){}});
  await sql`select request_id from applicant_intake.forms limit 0`;
  const server=applicantServer({sql,botToken:process.env.BOOKING_BOT_TOKEN,encryptionKey:process.env.BOOKING_PROFILE_ENCRYPTION_KEY});
  server.listen(Number(process.env.PORT || 3010),process.env.BOOKING_HOST || '127.0.0.1');
}
