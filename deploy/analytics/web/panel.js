'use strict';

const $ = id => document.getElementById(id);
const storageKey = 'tripPocket.analytics.v1';
const stamp = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const hour = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' });
let key = '';
let source = 'default';
let current = '';
let version = '';
let timer;
let busy = false;

function warning(text = '') {
  $('warning').textContent = text;
  $('warning').hidden = !text;
}

function status(phase, text, next = '') {
  $('status').dataset.phase = phase;
  $('stamp').textContent = text;
  $('next').textContent = next;
}

function clearReport() {
  current = '';
  version = '';
  const frame = $('report');
  frame.hidden = true;
  frame.removeAttribute('srcdoc');
  // Discard the previous browsing context before labelling the new source.
  frame.replaceWith(frame.cloneNode(false));
}

function lock(message = '') {
  key = '';
  source = 'default';
  clearReport();
  clearTimeout(timer);
  try { localStorage.removeItem(storageKey); } catch {}
  $('actions').hidden = $('sources').hidden = true;
  $('lock').hidden = false;
  status('locked', 'Закрытая панель');
  warning(message);
}

async function request(path, token, method = 'POST') {
  const stop = new AbortController();
  const timeout = setTimeout(() => stop.abort(), 12000);
  try {
    const headers = { Authorization: 'Bearer ' + token };
    if (path === 'report' || path === 'refresh') {
      headers['X-Report-Source'] = source;
      if (version && current) headers['X-Report-Version'] = version;
    }
    const response = await fetch('/api/' + path, {
      method, signal: stop.signal, headers,
      cache: 'no-store', credentials: 'omit', redirect: 'error', mode: 'same-origin',
    });
    if (response.status === 401) {
      if (path === 'connect' && key) return { key };
      lock(path === 'connect' ? 'Ссылка уже использована или устарела. Снова откройте команду на Mac.'
        : 'Срок доступа истёк. Подключите браузер заново.');
      return null;
    }
    if (response.status === 204) return {};
    if (!response.ok && response.status !== 429) throw new Error('Unavailable');
    return await response.json();
  } finally { clearTimeout(timeout); }
}

function schedule(delay) {
  clearTimeout(timer);
  if (key && !document.hidden) timer = setTimeout(() => update(), delay);
}

function select(next) {
  source = next;
  for (const id of ['stage', 'pilot']) $(id).setAttribute('aria-pressed', String(id === source));
  $('report').title = 'Статистика TripPocket · ' + $(source).textContent;
}

function show(data) {
  if (!['stage', 'pilot'].includes(data.source) || (source !== 'default' && data.source !== source)
      || !Array.isArray(data.sources) || !data.sources.includes(data.source)) {
    clearReport();
    status('error', 'Источник не подтверждён');
    warning('Не удалось проверить источник отчёта. Обновите страницу.');
    return;
  }
  select(data.source);
  $('sources').hidden = false;
  $('pilot').hidden = !data.sources.includes('pilot');
  const ready = Boolean(data.generated && (data.html || (data.version === version && current)));
  $('actions').hidden = false;
  $('lock').hidden = true;
  $('report').hidden = !ready;
  if (ready && data.html && data.html !== current) {
    // The existing report remains an isolated, script-free document.
    current = data.html;
    $('report').srcdoc = current;
  } else if (!ready) {
    current = '';
    $('report').removeAttribute('srcdoc');
  }
  version = ready ? data.version : '';
  const last = ready ? 'Обновлено ' + stamp.format(data.generated * 1000) + ' МСК' : 'Ждём отчёт';
  const next = data.next ? hour.format(data.next * 1000) + ' МСК' : '';
  status(data.refreshing ? 'busy' : data.failed ? 'error' : 'ok', last,
    data.refreshing ? 'Пересчёт…' : (data.failed ? 'Повтор в ' : 'Следующее обновление в ') + next);
  warning(data.failed ? (ready ? 'Не удалось обновить отчёт. Показаны последние доступные данные.'
    : 'Свежих данных пока нет. Попробуем получить их ещё раз.') : '');
  $('refresh').disabled = data.refreshing || data.cooldown > 0;
  $('refresh').setAttribute('aria-busy', String(data.refreshing));
  $('refresh').title = data.cooldown ? 'Повторное обновление доступно через 30 секунд' : 'Пересчитать сейчас';
  const untilNext = data.untilNext * 1000 + 4000;
  schedule(data.refreshing ? 1200 : Math.min(60000, data.cooldown ? data.cooldown * 1000 : 60000, untilNext));
}

async function update(manual = false) {
  if (busy || !key) return;
  busy = true;
  $('sources').setAttribute('aria-busy', 'true');
  clearTimeout(timer);
  if (manual) {
    $('refresh').disabled = true;
    $('refresh').setAttribute('aria-busy', 'true');
  }
  try {
    const data = manual ? await request('refresh', key) : await request('report', key, 'GET');
    if (data) show(data);
  } catch {
    $('actions').hidden = false;
    $('refresh').disabled = false;
    $('refresh').setAttribute('aria-busy', 'false');
    $('status').dataset.phase = 'error';
    $('next').textContent = 'Переподключение…';
    warning('Нет связи с HomeServer. Проверьте подключение Mac к сети.');
    schedule(15000);
  } finally {
    busy = false;
    $('sources').removeAttribute('aria-busy');
  }
}

for (const id of ['pilot', 'stage']) {
  $(id).onclick = () => {
    if (busy || !key || id === source) return;
    clearReport();
    select(id);
    warning();
    status('busy', 'Получаем отчёт…');
    $('refresh').disabled = true;
    void update();
  };
}
$('refresh').onclick = () => update(true);
$('exit').onclick = async () => {
  if (!key || busy) return;
  busy = true;
  clearTimeout(timer);
  try {
    if (await request('disconnect', key)) lock('Вы вышли из панели на этом устройстве.');
  } catch {
    warning('Не удалось завершить сеанс на сервере. Проверьте сеть и повторите выход.');
    schedule(15000);
  } finally { busy = false; }
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer);
  else void update();
});
window.addEventListener('online', () => update());
window.addEventListener('hashchange', () => { if (location.hash) location.reload(); });
window.addEventListener('pageshow', event => { if (event.persisted) void update(); });
window.addEventListener('storage', event => {
  if (event.key === storageKey || event.key === null) location.reload();
});

async function start() {
  const ticket = location.hash.slice(1);
  if (ticket) history.replaceState(null, '', '/');
  try { key = localStorage.getItem(storageKey) || ''; } catch {}
  if (ticket && /^[A-Za-z0-9_-]{43}$/.test(ticket)) {
    try {
      const session = await request('connect', ticket);
      if (!session) return;
      key = session.key;
      try { localStorage.setItem(storageKey, key); } catch {}
    } catch { return lock('Не удалось подключиться. Снова откройте команду на Mac.'); }
  }
  if (key) await update();
  else lock();
}
void start();
