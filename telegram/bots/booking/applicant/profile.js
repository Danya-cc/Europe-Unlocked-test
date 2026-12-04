const get=id=>document.getElementById(id);
const app=window.Telegram?.WebApp;
const initData=app?.initData || new URLSearchParams(location.hash.slice(1)).get('tgWebAppData');
app?.ready();
const grant=new URL(location.href).searchParams.get('form');
let index;
async function request(path,details={}) {
  const response=await fetch(path,{method:'POST',credentials:'omit',headers:{'content-type':'application/json'},
    body:JSON.stringify({initData,grant,...details})});
  const data=await response.json();
  if (!response.ok) throw Error(data.error || 'Не удалось сохранить форму.');
  return data;
}
function display(data) {
  index=data.saved+1;
  get('route').textContent=data.label+' · Москва · Заявка №'+data.request;
  get('profile').reset(); get('fields').replaceChildren(); get('error').textContent='';
  const complete=data.saved===data.people;
  get('status').textContent=complete ? 'Все анкеты сохранены. Можно вернуться в Telegram. Запись на приём ещё не оформлена.' :
    'Участник '+index+' из '+data.people+'. Сохранено анкет: '+data.saved+'.';
  get('profile').hidden=complete;
  if (complete) return;
  for (const {key,label,type,options,required} of data.fields) {
    const wrapper=document.createElement('label');
    wrapper.textContent=label+(required ? '' : ' (необязательно)');
    const input=document.createElement(options ? 'select':'input');
    input.name=key; input.required=required;
    if (options) for (const value of options) input.add(new Option(value,value));
    else {input.type=type;input.maxLength=400;}
    wrapper.append(input);get('fields').append(wrapper);
  }
}
const showError=err=>{get('error').textContent=err.message || 'Проверьте интернет и попробуйте ещё раз.';};
get('profile').addEventListener('submit',async event=>{
  event.preventDefault();
  const button=event.currentTarget.querySelector('button');
  if (button.disabled) return;
  button.disabled=true;
  try {
    const values=Object.fromEntries(new FormData(get('profile')));
    display(await request('/save',{index,values,formVersion:2,consent:get('consent').checked}));
    window.scrollTo(0,0);
  } catch(error){showError(error);} finally {button.disabled=false;}
});
if (grant && initData) request('/form').then(display).catch(error=>{get('status').textContent='';showError(error);});
else get('status').textContent='Откройте анкету кнопкой в личном чате @Europe_Unlocked_bot.';
