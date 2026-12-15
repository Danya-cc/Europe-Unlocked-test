import { ownerLoginCommand } from './owner-login.mjs';
import { cities } from './cities.mjs';

const statusText = {
  pending:'Команда ожидает обработчика на компьютере.',
  running:'Подготовка началась. Если Edge просит пройти проверку VFS, пройдите её в этом окне.',
  ready:'Итоговая форма открыта. Проверьте снимок и окно Edge. Последнюю кнопку нажмите самостоятельно.',
  review_check:'Проверьте окно Edge и Telegram. Доставка снимка или состояние итоговой формы требуют проверки.',
  unavailable:'В выбранном центре нет времени, подходящего под заявку.',
  ineligible:'Заявка больше не готова к подготовке. Проверьте её через /status.',
  failed:'Подготовка прервана. Проверьте сообщение VFS и локальный журнал.',
};

export async function prepareCommand(tx, owner, updateId, messageDate, requestId, cityArg, config) {
  const [account] = await tx`select owner_id from vfs_owner_auth.login_command where singleton and owner_id=${owner} for update`;
  if (!account) return {text:'Эта команда доступна владельцу бота.'};
  if (config?.vfsPreparationEnabled === false) {
    return {text:'Автоматическая подготовка VFS отключена. Для ручного входа в обычном Edge отправьте /vfs_login.'};
  }
  const [pilot] = config?.pilotEnabled ? await tx`select request_id::text, playwright_enabled, playwright_changed_at
    from booking_intake.vfs_pilot where singleton and owner_id=${owner}` : [];
  if (config?.pilotEnabled && !pilot) {
    return {text:'Пробная заявка недоступна. Для ручного входа отправьте /vfs_login.'};
  }
  if (pilot && requestId && pilot.request_id !== String(requestId)) {
    return {text:'Нет готовой пробной заявки с этим номером. Для подготовки откройте /vfs_pilot. Обычные заявки доступны через /status.'};
  }
  if (pilot?.playwright_enabled === false) {
    if (requestId) {
      const [ready] = await tx`select 1 from booking_intake.vfs_pilot p
        join booking_intake.profile_handoff r on r.id=p.request_id and r.owner_id=p.owner_id
        where p.singleton and p.owner_id=${owner} and r.id=${requestId} and not r.profiles_test_only`;
      if (!ready) return {text:'Нет готовой пробной заявки с этим номером. Проверьте /status.'};
    }
    const reply = await ownerLoginCommand(tx, owner, updateId, requestId ? 'login' : 'status', messageDate);
    return {text:'Ручной режим VFS-пилота. ' + reply.text};
  }
  const [job] = await tx`select status, changed_at > now() - interval '2 minutes' and (${pilot?.playwright_changed_at ?? null}::timestamptz is null
      or changed_at > ${pilot?.playwright_changed_at ?? null}::timestamptz) as fresh_pending,
    changed_at > now() - interval '30 minutes' as fresh_running
    from vfs_owner_auth.prepare_command where singleton and owner_id=${owner}`;
  const expired = job?.status === 'pending' && !job.fresh_pending || job?.status === 'running' && !job.fresh_running;
  if (!requestId) return {text:expired ? 'Время ожидания истекло. Отправьте /vfs_prepare НОМЕР ещё раз.' :
    job ? statusText[job.status] : 'Подготовка ещё не запускалась. Отправьте /vfs_prepare НОМЕР.'};
  if (job && !expired && ['pending','running'].includes(job.status)) return {text:statusText[job.status]};
  if (!Number.isSafeInteger(messageDate) || Math.abs(Date.now()/1000-messageDate) >= 120)
    return {text:'Команда устарела. Отправьте её ещё раз.'};
  const [application] = await tx`select r.cities from booking_intake.profile_handoff r
    where r.id=${requestId} and r.owner_id=${owner} and r.route='fr_vfs' and not r.profiles_test_only
    and not exists (select 1 from booking_private.applications a where a.owner_id='fr-intake:' || r.id::text
      and a.request_key='fr_vfs' and a.status <> 'searching')`;
  if (!application) return {text:'Нет готовой рабочей заявки с этим номером. Проверьте /status.'};
  const city = cityArg?.toLowerCase() ?? (application.cities.length === 1 ? application.cities[0] : null);
  if (!city || !Object.hasOwn(cities,city) || !application.cities.includes(city)) {
    const choices = application.cities.filter(key => Object.hasOwn(cities,key))
      .map(key => `${cities[key].name} — /vfs_prepare ${requestId} ${key}`);
    return {text:['Укажите один из городов заявки.', ...choices].join('\n')};
  }
  await tx`insert into vfs_owner_auth.prepare_command (update_id,owner_id,request_id,city,status)
    values (${updateId},${owner},${requestId},${city},'pending')
    on conflict (singleton) do update set update_id=excluded.update_id, owner_id=excluded.owner_id,
      request_id=excluded.request_id, city=excluded.city,status='pending',changed_at=now()`;
  return {text:'Подготовка заявки №'+requestId+' поставлена в очередь. Если Edge запросит проверку VFS, пройдите её вручную. Статус — /vfs_prepare.'};
}
