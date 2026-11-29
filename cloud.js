const service = 'https://jjpdhlerytpppnkgducf.supabase.co';
const publicKey = ''; // Можно задать публичный ключ здесь либо в настройках приложения.
const prefix = 'ogohuk-pwa:';
const readJSON = (storage, key) => {
  try { return JSON.parse(storage.getItem(key)); } catch { return null; }
};
const localKey = () => prefix + (session ? 'user:' + session.user.id : 'guest');
let session = readJSON(localStorage, prefix + 'session');
let key = publicKey || localStorage.getItem(prefix + 'key') || '';
let record, stored, conflict, pendingSync, switching = false, timer;
let statusText = 'Локальный режим';

function status(message) {
  statusText = message;
  $('.save').textContent = message;
  const el = $('#syncState');
  if (el) el.textContent = message;
  const buttons = $('#resolveSync');
  if (buttons) buttons.hidden = !conflict;
}

function persist(candidate) {
  const name = localKey();
  try {
    if (localStorage.getItem(name) !== stored) {
      const recovery = prefix + 'recovery:' + uid();
      localStorage.setItem(recovery, JSON.stringify(candidate.data));
      download('ogohuk-tab-recovery.json', JSON.stringify({version:2,data:candidate.data}), 'application/json');
      status('Изменения другой вкладки. Скачана копия этой вкладки. Перезагрузите страницу.');
      return false;
    }
    const value = JSON.stringify(candidate);
    localStorage.setItem(name, value);
    record = candidate;
    stored = value;
    return true;
  } catch {
    status('Память браузера недоступна. Скачайте копию.');
    return false;
  }
}

function loadWorkspace() {
  stored = localStorage.getItem(localKey());
  const existing = readJSON(localStorage, localKey());
  const legacy = session ? null : readJSON(localStorage, 'ogohuk-v1');
  const validLegacy = safeData(legacy);
  record = existing && safeData(existing.data) ? existing :
    {data: validLegacy ? legacy : structuredClone(starter), base:null, dirty:false, imports:[]};
  conflict = null;
  applyWorkspace(record.data);
  if (!existing && validLegacy) persist({...record,data:structuredClone(state)});
  status(session ? 'Сохранено на устройстве' : 'Локальный режим');
  if (session) scheduleSync(0);
}

function publicCredential(value) {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return true;
  try { return JSON.parse(atob(value.split('.')[1].replaceAll('-', '+').replaceAll('_', '/'))).role === 'anon'; }
  catch { return false; }
}

async function api(path, {method='GET', body, token}={}) {
  const headers = {apikey:key};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(service + path, {
    method, headers, body:body && JSON.stringify(body), cache:'no-store', signal:AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const error = new Error('Supabase: HTTP ' + response.status);
    error.status = response.status;
    throw error;
  }
  if (response.status === 204 || path.startsWith('/auth/v1/recover?')) return null;
  return response.json();
}

function keepSession(value) {
  if (value) localStorage.setItem(prefix + 'session', JSON.stringify(value));
  else localStorage.removeItem(prefix + 'session');
  session = value;
}

async function accessToken() {
  const refresh = async () => {
    const current = readJSON(localStorage,prefix+'session');
    if (current?.user.id !== session?.user.id) throw new Error('Сеанс изменился в другой вкладке. Перезагрузите страницу.');
    session = current;
    if (current.expires_at * 1000 > Date.now() + 45000) return current.access_token;
    const refreshed = await api('/auth/v1/token?grant_type=refresh_token', {
      method:'POST',body:{refresh_token:current.refresh_token}
    });
    const fresh = {...refreshed, expires_at:refreshed.expires_at || Math.floor(Date.now()/1000) + refreshed.expires_in};
    if (fresh.user.id !== current.user.id) throw new Error('Не совпадает аккаунт');
    if (readJSON(localStorage,prefix+'session')?.refresh_token !== current.refresh_token)
      throw new Error('Сеанс изменился. Повторите синхронизацию.');
    keepSession(fresh);
    return fresh.access_token;
  };
  return navigator.locks ? navigator.locks.request(prefix+'auth',refresh) : refresh();
}

function scheduleSync(delay=750) {
  clearTimeout(timer);
  if (session && !switching) timer = setTimeout(() => sync(), delay);
}

async function readCloud(token) {
  const rows = await api('/rest/v1/ogohuk_data?select=data,updated_at&user_id=eq.' + encodeURIComponent(session.user.id), {token});
  if (rows.length > 1) throw new Error('Для аккаунта найдено несколько строк.');
  const row = rows[0];
  if (row && !safeData(row.data)) throw new Error('Неизвестный формат в облаке. Облачная запись сохранена.');
  return row || null;
}

async function writeCloud(token, data, expected) {
  const rows = await api('/rest/v1/rpc/ogohuk_save', {
    method:'POST',token,body:{p_expected:expected,p_data:data}
  });
  return rows[0]?.updated_at || null;
}

function applyRemote(row) {
  const next = {...record,data:row ? row.data : structuredClone(starter),base:row?.updated_at ?? null,dirty:false};
  if (!persist(next)) return false;
  conflict = null;
  applyWorkspace(next.data);
  status(row ? 'Синхронизировано' : 'Облако готово к первой записи');
  return true;
}

function sync(choice) {
  if (!session || switching || pendingSync || (!choice && conflict)) return pendingSync;
  if (!navigator.onLine) { status('Нет сети · данные на устройстве'); return; }
  pendingSync = (async () => {
    status('Синхронизация…');
    const token = await accessToken();
    const row = await readCloud(token);
    const revision = row?.updated_at ?? null;
    const latestChoice = choice && conflict?.revision === revision;
    if (latestChoice && choice === 'remote') {
      if (!confirm('Применить облачную версию? Текущая версия будет скачана.')) {
        status('Конфликт версий'); return;
      }
      downloadSnapshot(record.data, 'local');
      applyRemote(row); return;
    }
    if (record.dirty && (revision !== record.base || choice) && !(latestChoice && choice === 'local')) {
      conflict = {revision,row};
      status('Конфликт версий · выберите в разделе «Облако»');
      return;
    }
    if (record.dirty) {
      if (choice === 'local') {
        if (!confirm('Заменить показанную облачную версию локальной? Облачная версия будет скачана.')) {
          status('Конфликт версий'); return;
        }
        if (row) downloadSnapshot(row.data, 'cloud');
      }
      if (localStorage.getItem(localKey()) !== stored) {status('Другая вкладка изменила данные. Перезагрузите страницу.');return;}
      const sent = record;
      const savedRevision = await writeCloud(token, sent.data, revision);
      if (!savedRevision) {
        const changed = await readCloud(token);
        conflict = {revision:changed?.updated_at ?? null,row:changed};
        status('Конфликт версий · облако изменилось во время записи');
        return;
      }
      conflict = null;
      if (persist({...record,base:savedRevision,dirty:record !== sent})) {
        status(record.dirty ? 'Есть новые изменения на устройстве' : 'Синхронизировано');
        if (record.dirty) scheduleSync();
      }
      return;
    }
    if (revision !== record.base) {
      if ($('#modal').open || document.activeElement?.matches('input,textarea,select')) {
        status('Есть новая облачная версия · закройте форму');
        return;
      }
      applyRemote(row); return;
    }
    status(row ? 'Синхронизировано' : 'Облако готово к первой записи');
  })().catch(error => {
    status(error.status === 401 || error.status === 400
      ? 'Проверьте ключ и сеанс. При необходимости войдите заново.'
      : (error.status ? error.message + ' · проверьте настройку таблицы и SQL' :
          error instanceof TypeError || error.name === 'TimeoutError' ? 'Сеть недоступна · данные на устройстве' : error.message));
  }).finally(() => { pendingSync = null; });
  return pendingSync;
}

async function authenticate(form, mode) {
  if (mode === 'recover') return requestRecovery(form);
  if (switching) return;
  if (!storageOK) { status('Скачайте копию изменений перед сменой аккаунта.'); return; }
  const data = new FormData(form);
  const nextKey = String(data.get('key') || key).trim();
  if (!publicCredential(nextKey)) { status('Введите публичный ключ publishable или legacy anon.'); return; }
  switching = true;
  key = nextKey;
  const credentials = {email:String(data.get('email')).trim(),password:data.get('password')};
  try {
    localStorage.setItem(prefix + 'key', key);
    const result = await api(mode === 'signup' ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password',
      {method:'POST',body:credentials});
    form.elements.password.value = '';
    if (!result.access_token) {status('Подтвердите адрес по письму, затем войдите.');return;}
    keepSession({...result,expires_at:result.expires_at || Math.floor(Date.now()/1000) + result.expires_in});
    loadWorkspace();
  } catch (error) {
    status(error.status ? 'Вход не выполнен. Проверьте данные и настройки Email в Supabase.' : 'Не удалось подключиться к Supabase.');
  } finally {
    switching = false;
    if (session) scheduleSync(0);
  }
}

let recoveryToken = '';
let recoveryHash = '';

function readRecoveryLink() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.get('type') === 'recovery' && (params.has('access_token') || params.has('token_hash'))) {
    recoveryToken = params.get('access_token') || '';
    recoveryHash = params.get('token_hash') || '';
  } else if (!params.has('error_code')) {
    return;
  }
  history.replaceState(null,'',location.pathname + location.search + '#cloud');
  if (!recoveryToken && !recoveryHash) status('Ссылка недействительна или истекла. Запросите новое письмо.');
}

async function requestRecovery(form) {
  if (switching || !form.elements.email.reportValidity()) return;
  const nextKey = form.elements.key.value.trim();
  if (!publicCredential(nextKey)) {status('Введите публичный ключ Supabase.');return;}
  switching = true;
  try {
    key = nextKey;
    localStorage.setItem(prefix+'key',key);
    const returnUrl = new URL('./',location.href);
    const path = '/auth/v1/recover?' + new URLSearchParams({redirect_to:returnUrl.href});
    await api(path,{method:'POST',body:{email:form.elements.email.value.trim()}});
    form.elements.password.value = '';
    status('Если аккаунт существует, письмо отправлено. Проверьте входящие и спам.');
  } catch (error) {
    status(error.status === 429 ? 'Слишком много запросов. Подождите перед повторной отправкой.' :
      'Письмо отправить не удалось. Проверьте публичный ключ и настройки Email в Supabase.');
  } finally {switching = false;}
}

async function updateRecoveredPassword(form) {
  if (switching || (!recoveryToken && !recoveryHash)) return;
  const nextKey = form.elements.key.value.trim();
  if (!publicCredential(nextKey)) {status('Введите публичный ключ Supabase.');return;}
  const password = form.elements.password.value;
  if (password !== form.elements.confirmPassword.value) {status('Пароли не совпадают.');return;}
  switching = true;
  try {
    key = nextKey;
    localStorage.setItem(prefix+'key',key);
    if (recoveryHash) {
      const verified = await api('/auth/v1/verify',{method:'POST',body:{type:'recovery',token_hash:recoveryHash}});
      recoveryToken = verified.access_token;
      recoveryHash = '';
    }
    await api('/auth/v1/user',{method:'PUT',token:recoveryToken,body:{password}});
    recoveryToken = '';
    status('Пароль обновлён. Войдите с новым паролем.');
    render();
  } catch (error) {
    if ([401,403].includes(error.status) || (recoveryHash && error.status === 400)) {
      recoveryToken = '';
      recoveryHash = '';
      status('Ссылка истекла или ключ не подходит. Запросите новое письмо.');
      render();
    } else {
      status('Пароль обновить не удалось. Попробуйте другой пароль длиной от 8 символов.');
    }
  } finally {switching = false;}
}

async function signOut() {
  if (switching || !storageOK) return;
  switching = true;
  try {
    await pendingSync;
    const token = session?.access_token;
    keepSession(null);
    loadWorkspace();
    if (token && navigator.onLine) await api('/auth/v1/logout?scope=local',{method:'POST',token}).catch(() => {});
  } finally { switching = false; }
}
