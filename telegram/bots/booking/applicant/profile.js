const get = id => document.getElementById(id);
const app = window.Telegram?.WebApp;
const initData = app?.initData || new URLSearchParams(location.hash.slice(1)).get('tgWebAppData');
const grant = new URL(location.href).searchParams.get('form');
const apiBase = location.origin === 'https://danya-cc.github.io'
  ? 'https://glhdadrnivtjmtpyahem.supabase.co/functions/v1/booking-profile/' : '/';
app?.ready();

let index, testOnly;
async function request(action, details = {}) {
  const res = await fetch(apiBase + action, {
    method:'POST', credentials:'omit', cache:'no-store', referrerPolicy:'no-referrer',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify({initData,grant,...details}),
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || 'Не удалось открыть анкету.');
  return data;
}
function field(label, control) {
  const wrapper = document.createElement('label');
  wrapper.append(label,control);
  get('fields').append(wrapper);
}
function phoneField(name,label,placeholder,part) {
  const input = document.createElement('input');
  Object.assign(input,{name,type:'tel',required:true,placeholder,autocomplete:part});
  field(label,input);
}
function display(data) {
  index = data.saved + 1;
  testOnly = data.testOnly;
  get('route').textContent = [data.label, data.criteria?.cities.join(', '), 'Заявка №' + data.request].filter(Boolean).join(' · ');
  get('visa').textContent = data.criteria ? data.criteria.category+' · '+data.criteria.subcategory : '';
  get('test-note').hidden = !testOnly;
  get('consent-label').textContent = testOnly
    ? 'Ввожу вымышленные данные и разрешаю сохранить тестовую анкету.'
    : 'Подтверждаю право передать данные заявителя. Разрешаю Europe Unlocked сохранить анкету и использовать её для записи в выбранном визовом центре в пределах указанных дат и времени.';
  get('profile').reset();
  get('fields').replaceChildren();
  get('error').textContent = '';
  const complete = data.saved === data.people;
  get('profile').hidden = complete;
  get('next').hidden = !complete;
  if (complete) {
    get('status').textContent = 'Сохранено анкет: '+data.saved+' из '+data.people+'. '+(testOnly
      ? 'Тестовая заявка готова. Визит в VFS не оформлен.'
      : 'Результат оформления можно посмотреть в разделе «Мои заявки» в Telegram.');
    return;
  }
  get('status').textContent = 'Заявитель '+index+' из '+data.people+'. Заполнено анкет: '+data.saved+'.';
  for (const {key,label,type,options,required} of data.fields) {
    if (key === 'phone') {
      phoneField('phoneCountryCode','Международный код телефона','+7','tel-country-code');
      phoneField('phoneNumber','Номер телефона без кода страны','Номер абонента','tel-national');
      continue;
    }
    const input = document.createElement(options ? 'select' : 'input');
    input.name=key; input.required=required;
    if (options) {
      const placeholder = new Option('Выберите вариант','',true,true);
      placeholder.disabled = true;
      input.add(placeholder);
      for (const option of options) input.add(new Option(option,option));
    } else {
      input.type=type; input.maxLength=400;
    }
    field(label+(required ? '' : ' (необязательно)'),input);
  }
}

function showError(error) { get('error').textContent=error.message || 'Проверьте соединение и попробуйте ещё раз.'; }
get('return-to-bot').addEventListener('click', event => {
  if (typeof app?.close === 'function') {
    event.preventDefault();
    app.close();
  }
});
get('profile').addEventListener('submit',async event=>{
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  try {
    const {phoneCountryCode,phoneNumber,...values} = Object.fromEntries(new FormData(get('profile')));
    const code = phoneCountryCode.trim().replace(/^\+/,'');
    if (!/^[1-9]\d{0,2}$/.test(code)) throw Error('Введите код страны, например +7.');
    values.phone = '+'+code+phoneNumber.trim();
    display(await request('save',{index,values,phoneCountryCode:code,formVersion:2,consent:get('consent').checked,testData:testOnly}));
    window.scrollTo(0,0);
  } catch (error) { showError(error); } finally { button.disabled=false; }
});
if (grant && initData) request('form').then(display).catch(error=>{get('status').textContent='';showError(error);});
else get('status').textContent = 'Откройте анкету кнопкой в личном чате @Europe_Unlocked_test_bot.';
