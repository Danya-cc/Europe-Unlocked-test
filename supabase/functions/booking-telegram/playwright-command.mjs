export async function playwrightCommand(tx, owner, value, messageDate) {
  const [pilot] = await tx`select 1 from booking_intake.vfs_pilot where singleton and owner_id=${owner} for update`;
  if (!pilot) return {text:'Эта команда доступна владельцу бота.'};
  if (value !== 'on' && value !== 'off') return {text:'Используйте /vfs_playwright on или /vfs_playwright off.'};
  if (!Number.isSafeInteger(messageDate) || Math.abs(Date.now()/1000-messageDate) >= 120) {
    return {text:'Команда устарела. Отправьте её ещё раз.'};
  }
  const enabled = value === 'on';
  await tx`update booking_intake.vfs_pilot
    set playwright_enabled=${enabled}, playwright_changed_at=clock_timestamp()
    where singleton and owner_id=${owner} and playwright_enabled is distinct from ${enabled}`;
  return {text:enabled ? 'Playwright для VFS-пилота включён.' : 'Playwright для VFS-пилота отключён.'};
}
