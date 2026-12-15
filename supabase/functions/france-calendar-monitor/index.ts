import postgres from 'npm:postgres@3.4.10';
import { checkCalendar, deliverAlert, readSource } from './worker.mjs';
import { telegramReviewNotice } from '../../../telegram/bots/booking/telegram.mjs';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, {max:1, prepare:false, connect_timeout:6, idle_timeout:10});
Deno.serve(async request => {
  if (request.method !== 'POST') return new Response(null,{status:405});
  const key = request.headers.get('X-Calendar-Key');
  if (!key || !/^[\da-f-]{36}$/.test(key)) return new Response(null,{status:403});
  try {
    const [auth] = await sql`select 1 from booking_calendar.worker_key where singleton and secret::text=${key}`;
    if (!auth) return new Response(null,{status:403});
    await checkCalendar(sql, () => readSource(Deno.env.get('TEST_VFS_CALENDAR_EXPORT_URL')));
    await deliverAlert(sql, async (owner:string, text:string) => {
      const botToken = Deno.env.get('TEST_BOOKING_BOT_TOKEN');
      if (!botToken) throw Error('Telegram unavailable');
      await telegramReviewNotice({botToken,owner}, owner, text);
    });
    return new Response(null,{status:204});
  } catch { console.error('Calendar worker failed'); return new Response(null,{status:503}); }
});
