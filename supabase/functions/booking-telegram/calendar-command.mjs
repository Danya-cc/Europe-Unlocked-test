export async function calendarCommand(tx, owner, action, messageDate) {
  const [allowed] = await tx`select 1 from vfs_owner_auth.login_command where singleton and owner_id=${owner}`;
  if (!allowed) return {text:'Эта команда доступна владельцу бота.'};
  if (action !== 'monitor_status') {
    if (!Number.isSafeInteger(messageDate) || Math.abs(Date.now()/1000-messageDate) >= 120)
      return {text:'Команда устарела. Отправьте её ещё раз.'};
    const enabled = action === 'monitor_start';
    await tx`update booking_calendar.monitor set enabled=${enabled},
      next_check=case when ${enabled} and not enabled then now() else next_check end where singleton`;
  }
  const [state] = await tx`select enabled,result,checked_at,
    case when blocked_until > now() then blocked_until end as pause from booking_calendar.monitor where singleton`;
  const text = [state.enabled ? 'Мониторинг включён.' : 'Мониторинг выключен.'];
  if (state.pause) text.push('Блокировка VFS до ' + utc(state.pause) + '.');
  if (state.result === 'missing_source') text.push('Источник календаря ещё не подключён.');
  if (state.result === 'error') text.push('Последняя проверка завершилась ошибкой источника.');
  if (state.checked_at) text.push('Последняя успешная проверка источника: ' + utc(state.checked_at) + '.');
  else text.push('Успешных проверок источника пока нет.');
  return {text:text.join('\n')};
}

function utc(value) {
  return new Date(value).toISOString().slice(0,16).replace('T',' ') + ' UTC';
}
