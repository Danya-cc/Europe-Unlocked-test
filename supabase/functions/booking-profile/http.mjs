const limit = 65536;

async function readFormBody(request) {
  if (Number(request.headers.get('Content-Length')) > limit) throw RangeError();
  const reader = request.body?.getReader();
  if (!reader) throw SyntaxError();
  const chunks = [];
  let size = 0;
  for (;;) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); throw RangeError(); }
    chunks.push(value);
  }
  return JSON.parse(await new Blob(chunks).text());
}

export function profileHttp(origin, handle) {
  return async request => {
    const headers = new Headers({'Cache-Control':'no-store','Vary':'Origin','X-Content-Type-Options':'nosniff'});
    const reply = (status,data) => Response.json(data,{status,headers});
    const from = request.headers.get('Origin');
    if (from && from !== origin) return reply(403,{error:'Недопустимый источник формы.'});
    if (from) headers.set('Access-Control-Allow-Origin',origin);
    const path = new URL(request.url).pathname;
    const action = path.match(/^\/(?:functions\/v1\/)?booking-profile\/(form|save)\/?$/)?.[1];
    if (!action) return reply(404,{error:'Страница не найдена.'});
    if (request.method==='OPTIONS') {
      headers.set('Access-Control-Allow-Methods','POST, OPTIONS');
      headers.set('Access-Control-Allow-Headers','Content-Type');
      return new Response(null,{status:204,headers});
    }
    if (request.method!=='POST') return reply(405,{error:'Ожидается POST.'});
    if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return reply(415,{error:'Ожидается JSON.'});
    let body;
    try { body = await readFormBody(request); }
    catch (err) { return reply(err instanceof RangeError ? 413 : 400,{error:'Некорректная форма.'}); }
    try { return reply(200,await handle(action,body)); }
    catch (err) {
      const status = [400,401,403,409].includes(err.status) ? err.status : 503;
      return reply(status,{error:status===503 ? 'Хранилище временно недоступно. Попробуйте ещё раз.' : err.message});
    }
  };
}
