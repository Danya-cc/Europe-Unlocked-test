import { ownerLoginCommand } from './owner-login.mjs';
import { calendarCommand } from './calendar-command.mjs';

export function vfsCommand(tx, owner, updateId, command, messageDate) {
  if (command.startsWith('monitor_')) return calendarCommand(tx, owner, command, messageDate);
  return ownerLoginCommand(tx, owner, updateId, command, messageDate);
}
