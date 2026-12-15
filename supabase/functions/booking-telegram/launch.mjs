import { createHmac, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

export const routes = {
  fr_vfs: 'Франция · VFS Global',
};

export const profilePage = 'https://danya-cc.github.io/europe-unlocked-test-form/';
export const vfsDashboard = 'https://visa.vfsglobal.com/rus/ru/fra/dashboard';

function signature(token, owner, payload) {
  return createHmac('sha256', token).update('booking-profile-v1\n' + owner + '\n' + payload).digest('hex');
}
export function formButton(config, owner, row, now = Date.now()) {
  if (!config?.url || !config.token || !Object.hasOwn(routes,row.route)) return null;
  const url = new URL(config.url);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid profile origin');
  const payload = [row.id,row.route,row.people,Math.floor(now/1000)+3600].join('.');
  url.searchParams.set('form', payload + '.' + signature(config.token,owner,payload));
  const action = row.profiles_ready_at ? 'Открыть заявку' : 'Заполнить анкету';
  return {text:action + ' №' + row.id,web_app:{url:url.href}};
}
export function verifyForm(token, owner, value, now = Date.now()) {
  if (typeof value !== 'string' || value.length > 200) return null;
  const [request,route,people,until,mac,...rest] = value.split('.');
  if (rest.length || !/^[1-9]\d{0,18}$/.test(request) || !Object.hasOwn(routes,route) ||
      !/^[1-9]\d{0,9}$/.test(people) || Number(people)>2147483647 ||
      !/^\d{10}$/.test(until) || Number(until)*1000 <= now || !/^[a-f0-9]{64}$/.test(mac ?? '')) return null;
  const expected = signature(token,owner,[request,route,people,until].join('.'));
  return timingSafeEqual(Buffer.from(expected),Buffer.from(mac)) ? {request,route,people:Number(people)} : null;
}
