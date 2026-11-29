const starter = structuredClone(state);
const calcDefaults = {...calc, name:'', sale:'', tax:4};
const printerRates = {P2S:{rate:18,power:0.2}, A1:{rate:10,power:0.12}};
const cents = value => Math.round((value + Number.EPSILON)*100)/100;
const validMoney = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const validTax = value => [0,4,6].includes(value);
const validId = value => typeof value === 'string' && /^[A-Za-z0-9-]+$/.test(value);
let loading = false;

function safeData(data) {
  try {
    if (!validState(data)) return false;
    if (data.trash && (!Array.isArray(data.trash) || !data.trash.every(o=>validId(o.id)))) return false;
    if (data.orders.some(o => (o.tax != null && !validTax(o.tax)) ||
        (o.due != null && typeof o.due !== 'string') ||
        (o.history && !Array.isArray(o.history)))) return false;
    if (data.calculations && (!Array.isArray(data.calculations) || !data.calculations.every(r =>
        r && validId(r.id) && typeof r.date === 'string' && validCalc(r.input)))) return false;
    return !data.expenses || (Array.isArray(data.expenses) && data.expenses.every(r =>
      r && validId(r.id) && typeof r.name === 'string' && typeof r.date === 'string' && validMoney(r.amount)));
  } catch { return false; }
}

function validCalc(value) {
  return value && Object.hasOwn(printerRates,value.printer) && ['PLA','PETG'].includes(value.material) &&
    typeof value.name === 'string' && validTax(value.tax) &&
    ['weight','filament','hours','minutes','tariff','markup','extra'].every(k=>validMoney(value[k])) &&
    (value.sale === '' || validMoney(value.sale));
}

function applyWorkspace(data) {
  loading = true;
  try {
    state = normalize(structuredClone(data));
    state.calculations ??= [];
    state.expenses ??= [];
    calc = {...calcDefaults,...state.calculator};
    if (!validCalc(calc)) calc = {...calcDefaults};
    if ($('#modal').open) $('#modal').close();
    render();
  } finally { loading = false; }
  storageOK = true;
}

save = function () {
  if (loading) return true;
  const candidate = {...record, data:structuredClone(state), dirty:Boolean(session)};
  storageOK = persist(candidate);
  if (storageOK) {
    status(session ? (conflict ? 'Конфликт версий' : 'Ожидает синхронизации') : 'Сохранено на устройстве');
    scheduleSync();
  }
  return storageOK;
};

function downloadSnapshot(data, label) {
  download('ogohuk-' + label + '-' + today() + '.json',
    JSON.stringify({version:2,data},null,2),'application/json');
}

function localSource() {
  const guest = readJSON(localStorage,prefix+'guest')?.data;
  if (safeData(guest)) return guest;
  const legacy = readJSON(localStorage,'ogohuk-v1');
  return safeData(legacy) ? legacy : null;
}

function mergeLegacy(base, source) {
  const next = structuredClone(base);
  let added = 0, skipped = 0;
  for (const section of ['orders','archive','calculations','expenses']) {
    next[section] ??= [];
    for (const item of source[section] || []) {
      const sameId = next[section].some(row=>row.id === item.id) ||
        (section === 'orders' && (next.trash || []).some(row=>row.id === item.id));
      const sameNumber = section === 'orders' && next.orders.some(row=>Number(row.number) === Number(item.number));
      if (sameId || sameNumber) { skipped++; continue; }
      next[section].push(structuredClone(item));
      added++;
    }
  }
  return {next,added,skipped};
}

async function importLocal() {
  if (!session || switching || !navigator.onLine || !storageOK) return;
  const source = localSource();
  if (!source) { status('Локальная копия не найдена.'); return; }
  await pendingSync;
  if (conflict || switching || !session) return;
  await sync();
  if (!['Синхронизировано','Облако готово к первой записи'].includes(statusText) || record.dirty) return;
  const existing = record.base !== null;
  const result = existing ? mergeLegacy(state,source) : {next:source};
  if (existing && !result.added) { status('Новых записей для переноса нет. Локальная копия доступна.'); return; }
  const prompt = existing
    ? `Добавить записей: ${result.added}. Пропустить совпадений: ${result.skipped}. Настройки и существующие записи останутся в облачной версии.`
    : 'Перенести локальную копию в пустой облачный профиль?';
  if (!confirm(prompt)) return;
  const before = record;
  pendingSync = (async () => {
    status('Перенос данных…');
    const token = await accessToken();
    const revision = await writeCloud(token,result.next,before.base);
    if (!revision) { status('Облако изменилось. Повторите перенос после синхронизации.'); return; }
    if (record !== before) { status('Перенос завершён. Есть новые локальные изменения.'); return; }
    if (applyRemote({data:result.next,updated_at:revision})) status('Перенос завершён');
  })().catch(() => status('Перенос не подтверждён. Проверьте синхронизацию и повторите.'))
    .finally(() => { pendingSync = null; scheduleSync(1500); });
  await pendingSync;
}

function cloudPage() {
  return title('Облако','Данные мастерской на смартфоне и компьютере.') +
    `<section class="panel"><p id="syncState" role="status">${esc(statusText)}</p>
    ${recoveryToken || recoveryHash ? `<form onsubmit="event.preventDefault();updateRecoveredPassword(this)">
    <div class="grid">${field('Новый пароль','password','','password','required minlength="8" autocomplete="new-password"')}
    ${field('Повторите новый пароль','confirmPassword','','password','required minlength="8" autocomplete="new-password"')}
    ${field('Публичный ключ Supabase','key',key,'text','required spellcheck="false" autocomplete="off"')}</div>
    <div class="actions"><button class="primary">Сохранить новый пароль</button>
    <button type="button" onclick="recoveryToken='';recoveryHash='';render()">Отмена</button></div></form>` :
    session ? `<p>${esc(session.user.email)}</p><div class="actions">
    <button class="primary" onclick="sync()">Синхронизировать</button>
    <button onclick="importLocal()">Перенести локальные данные</button>
    <button onclick="signOut()">Выйти</button></div>
    <div id="resolveSync" ${conflict?'':'hidden'}><div class="notice">Данные изменились на двух устройствах. Скачайте версии и выберите, какую применить.</div>
    <div class="actions"><button onclick="downloadSnapshot(state,'local')">Скачать локальную</button>
    <button onclick="conflict?.row && downloadSnapshot(conflict.row.data,'cloud')">Скачать облачную</button>
    <button onclick="sync('remote')">Применить облачную</button>
    <button onclick="sync('local')">Отправить локальную</button></div></div>` :
    `<form id="authForm" onsubmit="event.preventDefault();authenticate(this,event.submitter?.value)">
    <div class="grid">${field('Электронная почта','email','','email','required autocomplete="username"')}
    ${field('Пароль','password','','password','required autocomplete="current-password" minlength="6"')}
    ${field('Публичный ключ Supabase','key',key,'text','required spellcheck="false" autocomplete="off"')}</div>
    <div class="actions"><button class="primary" value="login">Войти</button><button value="signup">Регистрация</button>
    <button value="recover" formnovalidate>Забыли пароль?</button></div></form>`}
    <div class="actions">${localSource()?'<button onclick="downloadSnapshot(localSource(),\'guest\')">Скачать локальную копию до входа</button>':''}
    <a href="#settings">Настройки мастерской</a></div></section>`;
}

cost = function (input) {
  const {rate,power} = printerRates[input.printer];
  const time = input.hours + input.minutes/60;
  const material = input.weight*input.filament/1000;
  const electric = time*power*input.tariff;
  const depreciation = time*rate;
  const supplies = time*7;
  const subtotal = material+electric+depreciation+supplies+input.extra;
  const reserve = subtotal*0.1;
  const total = cents(subtotal+reserve);
  const price = input.sale === '' ? cents(total*(1+input.markup/100)) : cents(input.sale);
  const tax = cents(price*input.tax/100);
  const profit = cents(price-tax-total);
  return {material,electric,depreciation,supplies,reserve,total,price,tax,profit,margin:price ? profit/price*100 : 0};
};

calculator = function () {
  return title('Калькулятор печати','Себестоимость, цена продажи и прибыль по всей партии.') +
    `<div class="twocol"><form class="panel" id="calcForm"><div class="grid">
    ${field('Название модели','name',calc.name,'text','maxlength="150"')}
    ${select('Принтер','printer',['A1','P2S'],calc.printer)}
    ${select('Материал','material',['PLA','PETG'],calc.material)}
    ${field('Вес, г','weight',calc.weight,'number','required')}
    ${field('Филамент, ₽/кг','filament',calc.filament,'number','required')}
    ${field('Часы','hours',calc.hours,'number','required')}
    ${field('Минуты','minutes',calc.minutes,'number','required')}
    ${field('Тариф, ₽/кВт·ч','tariff',calc.tariff,'number','required')}
    ${field('Дополнительные расходы, ₽','extra',calc.extra,'number','required')}
    ${field('Наценка, %','markup',calc.markup,'number','required')}
    ${field('Цена вручную, ₽','sale',calc.sale,'number','placeholder="По наценке"')}
    ${select('Налог, %','tax',['0','4','6'],String(calc.tax))}
    </div></form><section class="panel result"><h2>Цена продажи</h2>
    <div id="calcResult" aria-live="polite"></div><div class="actions">
    <button class="gold" onclick="archiveCalculation()">В архив</button>
    <button onclick="orderFromCalc()">Создать заказ</button>
    <button onclick="copyCalculation()">Копировать</button></div></section></div>
    <div class="notice">P2S — 18 ₽/ч и 0,2 кВт. A1 — 10 ₽/ч и 0,12 кВт. Расходники — 7 ₽/ч. Резерв — 10% от суммы затрат. Налог считается от цены продажи.</div>`;
};

const costRows = (r,input) => [
  ['Филамент',rub(r.material)],['Электроэнергия',rub(r.electric)],
  ['Амортизация',rub(r.depreciation)],['Расходники',rub(r.supplies)],
  ['Дополнительные расходы',rub(input.extra)],['Резерв',rub(r.reserve)],
  ['Себестоимость',rub(r.total)],['Налог',rub(r.tax)],['Прибыль',rub(r.profit)],
  ['Маржа',r.margin.toLocaleString('ru-RU',{maximumFractionDigits:1})+'%']
];

bindCalc = function () {
  const form = $('#calcForm');
  const result = $('#calcResult');
  for (const unit of ['hours','minutes']) form.elements[unit].step = '1';
  function update(persistChange) {
    if (!form.checkValidity()) {
      result.textContent = 'Проверьте параметры расчёта.';
      return;
    }
    if (persistChange) {
      const fields = Object.fromEntries(new FormData(form));
      for (const k of ['weight','filament','hours','minutes','tariff','markup','extra','tax']) fields[k] = Number(fields[k]);
      if (fields.sale !== '') fields.sale = Number(fields.sale);
      if (!validCalc(fields)) return;
      calc = fields;
      state.calculator = {...calc};
    }
    const r = cost(calc);
    result.innerHTML = `<div class="big">${rub(r.price)}</div>` + costRows(r,calc).map(([label,value]) =>
      `<div class="costrow"><span>${label}</span><b>${value}</b></div>`).join('');
  }
  form.oninput = () => update(true);
  form.onsubmit = e => e.preventDefault();
  update(false);
};

const workshopDraft = render;
render = function () {
  const page = location.hash.slice(1);
  const sections = {cloud:cloudPage,finance:financePage,calculations:calculationsPage};
  if (Object.hasOwn(sections,page)) {
    $('#nav').innerHTML = Object.entries(pages).map(([id,[icon,label]]) =>
      `<a href="#${id}" ${id===page?'class="active" aria-current="page"':''}><i>${icon}</i>${label}</a>`).join('');
    $('#crumb').textContent = pages[page][1];
    $('#app').innerHTML = sections[page]();
    return;
  }
  workshopDraft();
};
window.removeEventListener('hashchange',workshopDraft);
window.addEventListener('hashchange',render);
Object.assign(pages,{calculations:['◷','Архив'],finance:['₽','Финансы'],cloud:['☁','Облако']});

function archiveCalculation() {
  if (!$('#calcForm').reportValidity()) return;
  if (!calc.name.trim()) { $('#calcForm').elements.name.focus(); toast('Укажите название модели'); return; }
  state.calculations.unshift({id:uid(),date:today(),input:{...calc}});
  if (save()) toast('Расчёт сохранён в архиве');
}

function calculationsPage() {
  return title('Архив расчётов','Сохранённые параметры печати и цены.', '<a href="#calculator">Новый расчёт</a>')+
    `<div class="actions archive-links"><button onclick="view='archive';filter={client:'',model:'',material:'',status:''};location.hash='orders'">Прежние расчёты мастерской</button></div>
    <div class="panel tablewrap"><table><thead><tr><th>Дата</th><th>Модель</th><th>Принтер</th><th>Себестоимость</th><th>Цена</th><th>Прибыль</th><th></th></tr></thead><tbody>
    ${state.calculations.map(({id,date,input})=>{const r=cost(input);return `<tr><td>${esc(date)}</td><td>${esc(input.name)}</td><td>${esc(input.printer)}</td>
    <td>${rub(r.total)}</td><td>${rub(r.price)}</td><td>${rub(r.profit)}</td><td><button onclick="loadCalculation('${id}')">Открыть</button></td></tr>`;}).join('') ||
    '<tr><td colspan="7">Сохранённых расчётов пока нет.</td></tr>'}</tbody></table></div>`;
}
function loadCalculation(id) {
  const row = state.calculations.find(item=>item.id===id);
  if (!row) return;
  calc = {...row.input};
  location.hash = 'calculator';
}
orderFromCalc = function () {
  if (!$('#calcForm').reportValidity()) return;
  const r = cost(calc);
  editOrder(null,{model:calc.name,printer:calc.printer,material:calc.material,price:r.price,cost:r.total,tax:calc.tax,
    note:`Вес ${calc.weight} г. Время ${calc.hours} ч ${calc.minutes} мин. Филамент ${rub(calc.filament)}/кг.`});
};
async function copyCalculation() {
  if (!$('#calcForm').reportValidity()) return;
  const r = cost(calc);
  const summary = [calc.name || 'Расчёт печати', 'Цена продажи — '+rub(r.price),
    ...costRows(r,calc).map(([label,value])=>label+' — '+value)].join('\n');
  try { await navigator.clipboard.writeText(summary); toast('Расчёт скопирован'); }
  catch { download('ogohuk-calculation.txt',summary,'text/plain'); }
}

function finances(data) {
  const result = {paid:0,due:0,cost:0,tax:0,expenses:0};
  for (const o of data.orders) {
    result.paid += o.paid;
    result.due += Math.max(0,o.price-o.paid);
    if (o.status === 'Готово') result.cost += o.cost;
    result.tax += cents(o.paid*(o.tax??0)/100);
  }
  result.expenses = data.expenses.reduce((sum,row)=>sum+row.amount,0);
  result.profit = cents(result.paid-result.cost-result.tax-result.expenses);
  return result;
}
stats = function () {
  const r = finances(state);
  const cards = [['Получено оплат',rub(r.paid)],['Осталось получить',rub(r.due)],['Учтено затрат',rub(r.cost+r.expenses+r.tax)],['Расчётный результат',rub(r.profit)]];
  return '<div class="stats">'+cards.map(([name,value])=>`<div class="stat"><small>${name}</small><strong>${value}</strong></div>`).join('')+'</div>';
};
function financePage() {
  const r = finances(state);
  return title('Финансы','Оплаты по рабочим заказам и дополнительные расходы.')+stats()+
    `<div class="notice">Результат = полученные оплаты − себестоимость готовых заказов (${rub(r.cost)}) − налог с полученных оплат (${rub(r.tax)}) − отдельные расходы (${rub(r.expenses)}). Оплату и налог можно изменить в карточке заказа.</div>
    <form id="expenseForm" class="panel" onsubmit="addExpense(event)"><h2>Добавить расход</h2><div class="grid">
    ${field('Назначение','name','','text','required maxlength="150"')}
    ${field('Сумма, ₽','amount','','number','required')}
    ${field('Дата','date',today(),'date','required')}</div><div class="actions"><button class="primary">Записать расход</button></div></form>
    <div class="panel tablewrap expense-list"><table><thead><tr><th>Дата</th><th>Расход</th><th>Сумма</th><th></th></tr></thead><tbody>
    ${state.expenses.map(r=>`<tr><td>${esc(r.date)}</td><td>${esc(r.name)}</td><td>${rub(r.amount)}</td><td><button onclick="removeExpense('${r.id}')">Удалить</button></td></tr>`).join('') ||
    '<tr><td colspan="4">Расходов пока нет.</td></tr>'}</tbody></table></div>`;
}
function addExpense(event) {
  event.preventDefault();
  const row = Object.fromEntries(new FormData(event.target));
  row.name = row.name.trim();
  row.amount = cents(Number(row.amount));
  if (!row.name || !validMoney(row.amount) || row.amount === 0) { toast('Укажите назначение и сумму больше нуля'); return; }
  state.expenses.unshift({...row,id:uid()});
  save(); render();
}
function removeExpense(id) {
  if (!confirm('Удалить расход?')) return;
  state.expenses = state.expenses.filter(row=>row.id!==id);
  save(); render();
}

restore = async function (input) {
  const file = input.files[0];
  if (!file || file.size > 15*1024*1024) { input.value=''; return; }
  try {
    const backup = JSON.parse(await file.text());
    if (![1,2].includes(backup.version) || !safeData(backup.data)) throw new Error();
    if (session) {
      if (conflict || record.dirty) { toast('Сначала разрешите конфликт или синхронизируйте изменения'); return; }
      if (!confirm('Загрузить копию в локальный профиль без изменения облака?')) return;
      const guestKey = prefix+'guest';
      const previous = readJSON(localStorage,guestKey)?.data;
      if (previous) downloadSnapshot(previous,'previous-guest');
      localStorage.setItem(guestKey,JSON.stringify({data:backup.data,base:null,dirty:false}));
      render();
      status('Файл загружен в локальный профиль. Для переноса выберите «Перенести локальные данные».');
      return;
    }
    if (!confirm('Восстановить локальный профиль? Текущая версия будет скачана.')) return;
    downloadSnapshot(state,'before-restore');
    const old = state;
    applyWorkspace(backup.data);
    if (!save()) { applyWorkspace(old); storageOK = false; return; }
    toast('Резервная копия восстановлена');
  } catch { toast('Файл резервной копии не подходит.'); }
  finally { input.value=''; }
};
backup = () => downloadSnapshot(state,'backup');

loadWorkspace();
readRecoveryLink();
if (location.hash === '#cloud') render();
window.addEventListener('storage',event=>{
  if (event.key !== prefix+'session') return;
  const latest = readJSON(localStorage,prefix+'session');
  if (latest?.user.id !== session?.user.id) {
    if (storageOK) location.reload();
    else status('Сеанс изменился. Скачайте копию перед перезагрузкой.');
  }
});
window.addEventListener('online',()=>scheduleSync(0));
window.addEventListener('offline',()=>{if(session)status('Нет сети · данные на устройстве');});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)scheduleSync(0);});
setInterval(()=>{if(!document.hidden)scheduleSync(0);},30000);
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').catch(()=>{});
}
let installPrompt;
window.addEventListener('beforeinstallprompt',event=>{
  event.preventDefault();
  installPrompt = event;
  $('#install').hidden = false;
});
$('#install').onclick = async () => {
  if (!installPrompt) return;
  await installPrompt.prompt();
  installPrompt = null;
  $('#install').hidden = true;
};
window.addEventListener('appinstalled',()=>{$('#install').hidden=true;});
