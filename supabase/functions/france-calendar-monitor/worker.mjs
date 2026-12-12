import { publishExport } from '../../../telegram/bots/booking/applicant/calendar-export.mjs';

export async function readSource(address, fetcher = fetch) {
  if (!address) return {kind:'missing_source'};
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.username || url.password) throw Error('Invalid export URL');
  const response = await fetcher(url, {redirect:'error', signal:AbortSignal.timeout(8000), headers:{Accept:'application/json'}});
  if (!/application\/json\b/i.test(response.headers.get('content-type') || '')) throw Error('Expected export JSON');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 256 * 1024) throw Error('Export too large');
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  const data = JSON.parse(await new Blob(chunks).text());
  if ([200,403,429].includes(response.status) && String(data?.error?.code ?? data?.code) === '429201') return {kind:'blocked'};
  if (!response.ok) throw Error('Export unavailable');
  const exports = Array.isArray(data) ? data : [data];
  return {kind:'ok', exports};
}

export async function checkCalendar(sql, source) {
  await sql.begin(async tx => {
    const [due] = await tx`select singleton from booking_calendar.monitor where singleton and enabled
      and next_check <= now() and (blocked_until is null or blocked_until <= now()) for update skip locked`;
    if (!due) return;
    let result;
    try {
      const report = await source();
      result = report.kind;
      if (result === 'ok') {
        await tx.savepoint(async writer => {
          await writer`set local role booking_calendar_publisher`;
          for (const item of report.exports) await publishExport(writer, item, 'live');
          await writer`reset role`;
        });
      }
    } catch { result = 'error'; }
    if (result === 'blocked') {
      await tx`with paused as (update booking_calendar.monitor set result='blocked',
        blocked_until=clock_timestamp()+interval '2 hours' where singleton returning blocked_until)
        insert into booking_calendar.block_alerts(blocked_until) select blocked_until from paused`;
    } else {
      await tx`update booking_calendar.monitor set result=${result}, next_check=clock_timestamp()+interval '15 minutes',
        checked_at=case when ${result}='ok' then clock_timestamp() else checked_at end where singleton`;
    }
  });
}

export async function deliverAlert(sql, send) {
  await sql.begin(async tx => {
    const [alert] = await tx`select blocked_until from booking_calendar.block_alerts where delivered_at is null
      and retry_at <= now() order by blocked_until limit 1 for update skip locked`;
    if (!alert) return;
    const [account] = await tx`select owner_id from vfs_owner_auth.login_command where singleton`;
    try {
      if (!account?.owner_id) throw Error('Owner missing');
      const until = new Date(alert.blocked_until).toISOString().slice(0,16).replace('T',' ');
      await send(String(account.owner_id), 'Календарь VFS сообщил о блокировке на два часа (429201). Пауза до ' + until + ' UTC.');
    } catch {
      await tx`update booking_calendar.block_alerts set retry_at=clock_timestamp()+interval '5 minutes' where blocked_until=${alert.blocked_until}`;
      return;
    }
    await tx`update booking_calendar.block_alerts set delivered_at=clock_timestamp() where blocked_until=${alert.blocked_until}`;
  });
}
