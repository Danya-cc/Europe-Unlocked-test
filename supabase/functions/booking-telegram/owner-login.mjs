export async function ownerLoginCommand(tx, owner, updateId, command, messageDate) {
  const [job] = await tx`select state, extract(epoch from (now()-changed_at))::int as age
    from vfs_owner_auth.login_command where singleton and owner_id=${owner} for update`;
  if (!job) return {text:'Эта команда доступна владельцу бота.'};
  const expired = (job.state === 'pending' && job.age >= 120) || (job.state === 'running' && job.age >= 1800);
  const states = {
    idle:'Вход ещё не запускался.', pending:'Команда ожидает подключения компьютера.',
    running:'Запускаю Microsoft Edge на компьютере.',
    ready:'Команда запуска Edge выполнена. Войдите в VFS в окне браузера. Статус входа виден только в самом кабинете.',
    failed:'Предыдущая попытка не завершилась. Для запуска Edge отправьте /vfs_login.',
  };
  if (command === 'status' || (!expired && ['pending','running'].includes(job.state))) {
    return {text:expired ? 'Время ожидания истекло. Для новой попытки отправьте /vfs_login.' : states[job.state]};
  }
  if (!Number.isSafeInteger(messageDate) || Math.abs(Date.now()/1000-messageDate) >= 120) {
    return {text:'Команда устарела. Для входа отправьте /vfs_login ещё раз.'};
  }
  await tx`update vfs_owner_auth.login_command set update_id=${updateId}, state='pending', changed_at=now()
    where singleton and owner_id=${owner}`;
  return {text:'Команда принята. На компьютере откроется обычный Microsoft Edge. Введите почту и пароль в окне VFS и пройдите проверку. Проверить запуск браузера можно командой /vfs_status.'};
}
