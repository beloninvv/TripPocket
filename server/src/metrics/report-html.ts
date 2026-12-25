import type { buildMetricsReport } from './report.js';

type Report = ReturnType<typeof buildMetricsReport>;

const integers = new Intl.NumberFormat('ru-RU');
const percentages = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 });
const fullDate = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric',
});
const shortDate = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'short' });

// Never interpolate an input string. These are the only dynamic values in the document.
function date(value: string, short = false) {
  const day = new Date(value + 'T00:00:00Z');
  if (day.toISOString().slice(0, 10) !== value) throw new RangeError('Invalid metrics date');
  return (short ? shortDate : fullDate).format(day);
}

function count(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Invalid metrics count');
  return integers.format(value);
}

function share(part: number, total: number) {
  const n = count(part);
  const base = count(total);
  if (part > total) throw new RangeError('Invalid metrics share');
  if (!total) return '<strong>—</strong><small>Нет данных</small>';
  const ratio = part / total;
  const label = ratio > 0 && ratio < .001 ? '&lt;0,1 %'
    : ratio > .999 && ratio < 1 ? '&gt;99,9 %' : percentages.format(ratio);
  return `<strong>${label}</strong><small>${n} из ${base}</small>`;
}

function timeline({ trend, today }: Report) {
  const peak = Math.max(...trend.map(item => item.active));
  const first = date(trend[0]!.date, true);
  const last = date(today, true);
  const bars = trend.map(item => {
    const label = `${date(item.date)} · ${count(item.active)}`;
    const height = peak ? 100 * item.active / peak : 0;
    return `<i title="${label}" style="height:${height}%"></i>`;
  }).join('');
  return `<section class="card trend">
    <div class="row"><h2>Активность по дням</h2><span>${first} – ${last}</span></div>
    ${peak ? `<div class="plot" aria-hidden="true">${bars}</div>
      <div class="row axis"><span>${first}</span><span>Максимум за день · ${count(peak)}</span><span>${last}</span></div>`
    : '<p class="empty">За последние 30 дней активных аккаунтов нет.</p>'}
    <details><summary>Число аккаунтов за каждый день</summary>
      <dl>${trend.map(item => `<div><dt>${date(item.date, true)}</dt><dd>${count(item.active)}</dd></div>`).join('')}</dl>
    </details>
  </section>`;
}

const labels = new Map<string, string>([
  ['tab_add', 'Добавить'], ['tab_journal', 'Журнал'], ['tab_overview', 'Обзор'],
  ['tab_trips', 'Поездки'], ['tab_funds', 'Копилки'], ['profile', 'Профиль'],
  ['income', 'Доход'], ['expense', 'Обычный расход'], ['trip_expense', 'Расход в поездке'],
  ['fund_expense', 'Покупка из копилки со своей долей'], ['fund_other', 'Покупка без своей доли'],
  ['fund_deposit', 'Пополнение копилки'], ['fund_return', 'Возврат из копилки'],
  ['create_fund', 'Создание копилки'], ['create_trip', 'Создание поездки'],
  ['ios', 'iOS'], ['android', 'Android'], ['other', 'Другие'],
]);

function label(key: string) {
  const title = labels.get(key);
  if (!title) throw new RangeError('Unexpected usage kind');
  return title;
}

const decimals = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
function average(value: number | null) {
  if (value === null) return '—';
  if (!Number.isFinite(value) || value < 0) throw new RangeError('Invalid usage average');
  return value > 0 && value < .01 ? '&lt;0,01' : decimals.format(value);
}

function ranking(rows: Report['usage']['tabs'] | Report['usage']['actions']) {
  const peak = Math.max(...rows.map(item => item.hits));
  return `<div class="rank"><div><span>За 30 дней</span><span>Аккаунтов</span><span>Раз</span></div>
    ${rows.map(item => {
      const n = count(item.hits);
      const width = peak ? 100 * item.hits / peak : 0;
      return `<div><span>${label(item.kind)}<i aria-hidden="true"><b style="width:${width}%"></b></i></span>
        <span>${count(item.accounts)}</span><strong>${n}</strong></div>`;
    }).join('')}</div>`;
}

function usagePanel(r: Report) {
  const u = r.usage;
  const f = u.onboarding;
  const a = u.entries;
  const buckets = ['До 5 минут', 'От 5 минут до часа', 'От часа до суток', 'От суток до 7 суток', '7 суток и больше'];
  const missing = f.late + f.noEntry;
  return `
  <div class="columns">
    <section class="card">
      <h2>Первые 7 суток</h2>
      <p>Новых аккаунтов за 90 дней · ${count(f.registered)}</p>
      <div class="metric"><span>Начали вовремя<small>Ручная запись за первые 168 часов</small></span><div>${share(f.inTime, f.matured)}</div></div>
      <div class="metric"><span>Не начали за 7 суток<small>Из них начали позже · ${count(f.late)}</small></span><div>${share(missing, f.matured)}</div></div>
      <p class="caption">Прошло меньше 7 суток · ${count(f.pending)}. Эти аккаунты пока не входят в доли.${f.unknown ? ` Недостаточно данных о сроке первой записи · ${count(f.unknown)}.` : ''}</p>
    </section>
    <section class="card">
      <h2>До первого расхода</h2>
      <p>С момента первого входа, включая новые аккаунты младше 7 суток</p>
      <div class="compact">${buckets.map((name, i) => `<div><span>${name}</span><strong>${count(f.firstExpense[i]!)}</strong></div>`).join('')}
        <div><span>Пока без расхода</span><strong>${count(f.noExpense)}</strong></div>
        ${f.expenseUnknown ? `<div><span>Срок неизвестен</span><strong>${count(f.expenseUnknown)}</strong></div>` : ''}
      </div>
    </section>
  </div>
  <div class="columns">
    <section class="card">
      <h2>Ручные записи за 30 дней</h2>
      <p>Доходы и личные расходы · ${count(a.entries)}</p>
      <div class="metric"><span>На активный аккаунт в день<small>Дней с записями по всем участникам · ${count(a.active)}</small></span><strong>${average(a.perActive)}</strong></div>
      <div class="metric"><span>На участника в день<small>Дней наблюдения, включая дни без записей · ${count(a.participants)}</small></span><strong>${average(a.perParticipant)}</strong></div>
      ${a.unknown ? `<p class="caption">Среднее недоступно. Дней с неизвестным числом записей · ${count(a.unknown)}.</p>` : ''}
      <details><summary>Посмотреть по дням</summary>
        <div class="daily"><div><span>Дата</span><span>Записей</span><span>На актив.</span><span>На всех</span></div>
        ${u.daily.slice().reverse().map(d => `<div><span>${date(d.date, true)}</span><span>${d.unknown || !d.participants ? '—' : count(d.entries)}</span><span>${average(d.perActive)}</span><span>${average(d.perParticipant)}</span></div>`).join('')}</div>
      </details>
    </section>
    <section class="card">
      <h2>Неактивные участники</h2>
      <p>Раньше вели записи, но ничего не добавили за 30 полных дней и сегодня</p>
      <div class="metric"><span>Среди начавших</span><div>${share(u.inactive.total, r.activated)}</div></div>
      <div class="compact">
        <div><span>Записи были в один день</span><strong>${count(u.inactive.firstDayOnly)}</strong></div>
        <div><span>Записывали в разные дни</span><strong>${count(u.inactive.repeated)}</strong></div>
        ${u.inactive.unknown ? `<div><span>Давно не было записей, частота неизвестна</span><strong>${count(u.inactive.unknown)}</strong></div>` : ''}
      </div>
    </section>
  </div>
  <div class="columns">
    <div>
      <section class="card">
        <h2>Открытия разделов</h2>
        ${ranking(u.tabs)}
      </section>
      <section class="card">
        <h2>Платформы за 30 дней</h2>
        <div class="daily"><div><span>Система</span><span>Всего</span><span>Активных</span><span>Записей</span></div>
        ${u.platforms.map(p => `<div><span>${label(p.platform)}</span><span>${count(p.accounts)}</span><span>${count(p.active)}</span><strong>${count(p.entries)}</strong></div>`).join('')}</div>
        <p class="caption">В каждой строке учитываем аккаунты с действиями на этой платформе. Один участник может пользоваться несколькими устройствами.</p>
      </section>
    </div>
    <section class="card">
      <h2>Использование функций</h2>
      <p>Копилками воспользовались · ${count(u.funds)}<br>Поездками воспользовались · ${count(u.trips)}</p>
      ${ranking(u.actions)}
      <p class="caption">Считаем создание и операции. Открытие вкладки само по себе сюда не входит. Пополнения, возвраты и покупки без личной доли не увеличивают число ручных записей.</p>
    </section>
  </div>`;
}

/** Self-contained local file. No account data, external assets or executable code. */
export function renderMetricsHtml(report: Report): string {
  const r = report;
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="robots" content="noindex,nofollow">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>TripPocket · Активность · ${date(r.today)}</title>
  <style>${styles}</style>
</head>
<body>
<main>
  <header>
    <div class="brand"><svg aria-hidden="true" viewBox="0 0 32 32" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
      <path d="M5 11V8l18-5v8M5 11h21a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2ZM28 16h-5a3 3 0 0 0 0 6h5"/>
    </svg>TripPocket</div>
    <span>Закрытый отчёт</span>
  </header>
  <h1>Активность аккаунтов</h1>
  <p>${date(r.today)} · Москва · Сегодняшний день ещё не завершён</p>
  ${!r.participants ? '<p class="empty">Пока нет участников со включённой статистикой. Рассчитать доли пока нельзя.</p>' : ''}
  <section class="card totals" aria-label="Активные аккаунты">
    <div><span>Участники</span><strong>${count(r.participants)}</strong></div>
    <div><span>Сегодня · DAU</span><strong>${count(r.dau)}</strong></div>
    <div><span>7 дней · WAU</span><strong>${count(r.wau)}</strong></div>
    <div><span>30 дней · MAU</span><strong>${count(r.mau)}</strong></div>
  </section>
  <p class="caption">Аккаунт активен, если за период была хотя бы одна ручная запись. Все три периода включают сегодня.</p>
  ${timeline(r)}
  ${usagePanel(r)}
  <div class="columns">
    <section class="card">
      <h2>Первые записи</h2>
      <div class="metric"><span>Сделали первую запись<small>Среди участников</small></span><div>${share(r.activated, r.participants)}</div></div>
      <div class="metric"><span>Вели записи в разные дни<small>Среди участников</small></span><div>${share(r.repeated, r.participants)}</div></div>
      <div class="metric"><span>Вели записи в разные дни<small>Среди сделавших первую запись</small></span><div>${share(r.repeated, r.activated)}</div></div>
      ${r.priorOnly ? `<p class="caption">Повторная активность — подтверждённый минимум. Аккаунтов с записями только до начала окна — ${count(r.priorOnly)}. Число активных дней для них неизвестно.</p>` : ''}
    </section>
    <section class="card">
      <h2>Частота за 7 дней</h2>
      <p>Сколько дней каждый аккаунт был активен</p>
      <div class="histogram">${r.frequency.map(item => `<div>
        <span>${count(item.days)} ${item.days === 1 ? 'день' : item.days > 1 && item.days < 5 ? 'дня' : 'дней'}</span>
        <i aria-hidden="true"><b style="width:${r.participants ? 100 * item.accounts / r.participants : 0}%"></b></i>
        <strong>${count(item.accounts)}</strong>
      </div>`).join('')}</div>
    </section>
  </div>
  <section class="card retention">
    <h2>Возврат после первой записи</h2>
    <p>Учитывается запись ровно через указанное число календарных дней.</p>
    <div class="intervals">${r.retention.map(item => `<div>
      <span>D${count(item.day)}</span>${share(item.returned, item.eligible)}
      ${item.dueToday ? `<small class="provisional">День возврата сегодня · ${count(item.dueToday)}</small>` : ''}
    </div>`).join('')}</div>
    <p class="caption">В расчёт каждого показателя входят только аккаунты с известной первой датой, для которых нужный день уже наступил. Результат за сегодня предварительный.</p>
  </section>
  <footer>
    <h2>Как читать отчёт</h2>
    <p>Окно наблюдения — 90 календарных дней, с ${date(r.start)} по ${date(r.today)} включительно. Даты считаются по Москве. Несколько записей за день дают один активный день.</p>
    <p>Статистика охватывает только аккаунты с включённой статистикой. Служебный аккаунт исключён. Первая запись означает первую ручную запись с начала наблюдения. Данные могут поступать с задержкой, когда устройство снова подключается к сети.</p>
    <p>Для старта и первого расхода учитываем только тех, кого наблюдаем с первого входа за последние 90 дней. После восстановления базы наблюдение начинается заново. Для средних берём последние 30 календарных дней с начала наблюдения за каждым участником, включая сегодня. Прочерк означает, что показатель не удалось рассчитать.</p>
    <p>Аккаунты с активностью до начала окна (${count(r.previouslyActive)}) исключены из D1, D7 и D30, поскольку дата первой записи неизвестна. Для подтверждения повторной активности достаточно двух дней в окне или дня в окне и активности раньше.</p>
  </footer>
</main>
</body>
</html>`;
}

const styles = `
* { box-sizing:border-box }
:root {
  --bg:#f2f4fa; --card:#fff; --ink:#121926; --muted:#576378; --line:#dfe4ee;
  --accent:#0966de; --soft:#e0edff; --bar:#4489e9; --track:#e8eef8;
  color-scheme:light; font:16px/1.45 system-ui,-apple-system,sans-serif;
  font-variant-numeric:tabular-nums; letter-spacing:-.015em
}
@media screen and (prefers-color-scheme:dark) {
  :root { color-scheme:dark; --bg:#08090b; --card:#1c1d21; --ink:#f7f8ff; --muted:#b6bdcc;
    --line:#383c45; --accent:#7cbaff; --soft:#172e50; --bar:#548ed9; --track:#303542 }
}
body { margin:0; background:var(--bg); color:var(--ink); overflow-wrap:anywhere }
main { width:min(100%,1080px); margin:auto; padding:24px clamp(14px,4vw,36px) 48px }
header,.row,.metric { display:flex; align-items:center; justify-content:space-between; gap:8px }
header { flex-wrap:wrap; padding-bottom:18px; border-bottom:1px solid var(--line); margin-bottom:28px }
.brand { display:flex; align-items:center; gap:7px; color:var(--accent); font-size:21px; font-weight:690; letter-spacing:-.04em }
h1,h2,p,dl,dd { margin:0 }
h1 { font-size:clamp(28px,5vw,46px); line-height:1.12; letter-spacing:-.047em; font-weight:690 }
h2 { font-size:clamp(19px,3vw,23px); line-height:1.2; letter-spacing:-.033em; font-weight:650 }
h1+p,h2+p,.caption,footer p { margin-top:8px }
p,small,header>span,.row>span,.totals span { color:var(--muted); font-size:15px }
small,.caption,.axis span,header>span,footer p { font-size:14px }
.card { background:var(--card); padding:clamp(16px,3vw,26px); border-radius:24px; margin-top:18px; box-shadow:0 2px 6px #10183007 }
.totals,.intervals,.columns { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)) }
.totals>div+div,.intervals>div+div { border-left:1px solid var(--line); padding-left:clamp(12px,2vw,24px) }
.totals strong,.intervals strong { display:block; font-size:clamp(30px,5vw,42px); line-height:1.18; letter-spacing:-.045em; margin-top:6px; font-weight:650 }
.totals>div:nth-child(2) strong,.intervals span { color:var(--accent) }
.empty { background:var(--soft); color:var(--ink); border-radius:16px; padding:18px; margin-top:16px }
.row { flex-wrap:wrap }
.plot { display:grid; grid-template-columns:repeat(30,minmax(0,1fr)); gap:clamp(2px,.55vw,7px); align-items:end; height:158px; margin:22px 0 8px; background:repeating-linear-gradient(to top,var(--line) 0 1px,transparent 1px 33.333%) }
.plot i { background:var(--bar); border-radius:5px 5px 0 0 }
.plot i:last-child { background:var(--accent) }
.axis { margin-bottom:10px }
summary { display:list-item; color:var(--accent); cursor:pointer; padding:10px 0; font-size:15px; font-weight:550 }
dl { display:grid; grid-template-columns:repeat(auto-fit,minmax(128px,1fr)); gap:0 20px; font-size:14px }
dl div { display:flex; justify-content:space-between; padding:6px 0; border-top:1px solid var(--line) }
.columns { grid-template-columns:repeat(2,minmax(0,1fr)); column-gap:18px }
.rank,.compact,.daily { margin-top:14px; font-size:15px }
.rank>div,.compact>div,.daily>div { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:12px; align-items:center; padding:9px 0; border-top:1px solid var(--line) }
.rank>div { grid-template-columns:minmax(0,1fr) minmax(46px,auto) minmax(36px,auto) }
.daily>div { grid-template-columns:repeat(4,minmax(0,1fr)); gap:4px; font-size:14px }
.rank>div:first-child,.daily>div:first-child { font-size:13px; color:var(--muted); border:0 }
.daily>div>:not(:first-child),.rank>div>:not(:first-child) { text-align:right }
.rank i,.rank b { display:block; height:6px; border-radius:8px; background:var(--track) }
.rank i { margin-top:7px }
.rank b { background:var(--bar) }
@media screen and (max-width:380px) {
  .daily>div { font-size:13px }
  .daily>div:first-child { font-size:11px }
}
.metric { border-top:1px solid var(--line); padding:13px 0; gap:20px }
.metric>div { text-align:right; flex:none }
.metric strong { font-size:21px; letter-spacing:-.03em }
.metric small,.intervals small { display:block }
.metric:first-of-type,.histogram,.intervals { margin-top:18px }
.histogram>div { display:grid; grid-template-columns:62px minmax(0,1fr) auto; gap:12px; align-items:center; font-size:15px; min-height:34px }
.histogram i,.histogram b { height:10px; background:var(--track); border-radius:8px }
.histogram b { display:block; background:var(--bar) }
.histogram strong { min-width:3ch; text-align:right }
.intervals { grid-template-columns:repeat(3,minmax(0,1fr)); margin-bottom:15px }
.intervals span { font-weight:650 }
.intervals .provisional { margin-top:6px }
footer { margin-top:28px }
footer h2 { font-size:18px }
@media screen and (max-width:740px) {
  .columns { grid-template-columns:1fr }
  .totals { grid-template-columns:repeat(2,minmax(0,1fr)); row-gap:18px }
  .totals>div:nth-child(3) { border:0; padding:0 }
}
@media screen and (max-width:510px) {
  .card { border-radius:20px }
  .totals span,.axis span,header>span { font-size:13px }
  .axis { gap:3px }
  .intervals { display:block }
  .intervals>div,.intervals>div+div { display:grid; grid-template-columns:42px 1fr auto; align-items:center; border:0; border-top:1px solid var(--line); padding:12px 0 }
  .intervals strong { margin:0; font-size:23px }
  .intervals .provisional { grid-column:1/-1 }
}
@page { size:A4; margin:9mm }
@media print {
  :root { --bg:#fff; --ink:#000; --muted:#333; --accent:#114d91; font-size:12px; line-height:1.32; print-color-adjust:exact }
  main { padding:0 }
  header { margin-bottom:10px; padding-bottom:8px }
  h1 { font-size:26px }
  h2 { font-size:17px }
  p,small,header>span,.row>span,.totals span,.caption,footer p,.histogram>div { font-size:12px }
  .card { border:1px solid var(--line); border-radius:12px; box-shadow:none; padding:11px; margin-top:9px; break-inside:avoid }
  .totals strong,.intervals strong { font-size:24px }
  .plot { height:72px; margin-top:10px }
  .axis,.intervals { margin-bottom:5px }
  .empty { margin-top:8px; padding:9px }
  .histogram>div { min-height:23px }
  .metric:first-of-type,.histogram,.intervals { margin-top:8px }
  .metric { padding:6px 0 }
  .metric strong { font-size:17px }
  details,summary { display:none }
  footer { break-inside:avoid; margin-top:14px }
  footer p { margin-top:5px }
}
`;
