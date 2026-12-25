import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { FundEntryRow, SphereRow, TripRow } from '../db/types';
import { useActiveTrip, useOwnDeposits, useSpheres, useTransactions } from '../hooks/data';
import { entryRoute, MAJOR_SPHERE_ID } from '../lib/fund';
import { categoryLabel } from '../lib/category';
import { formatAmount } from '../lib/currencies';
import { addMonths, formatDay, formatMonth, formatTime, startOfDay, startOfMonth } from '../lib/date';
import { getSetting } from '../repositories/settingsRepo';
import type { TransactionWithCategory as Entry } from '../repositories/transactionsRepo';
import {
  computeMonthlyHistory, computeMonthlyOverview, computeTripStats, savedByMonth,
  type CategoryStat, type DayStat, type SphereStat,
} from '../services/analytics';
import { spendingReport, type Period } from '../services/spendingReport';
import { RecurringPayments, SpendingInsights } from './SpendingInsights';
import { MonthNav } from './WalletUI';
import { overviewStyles } from './overviewStyles';

const palette = ['var(--accent)', '#65a897', '#e3a060', '#8092c9', '#cb8492', '#a8af70', '#a78ace'];
const category = (c: CategoryStat) => ({ name: c.name, is_default: c.isDefault });

export function WebOverview() {
  const { t } = useTranslation();
  const router = useRouter();
  const { tripId } = useLocalSearchParams<{ tripId?: string }>();
  const { trip } = useActiveTrip();
  const { transactions, loading, unresolved = [] } = useTransactions();
  const active = trip && trip.id === tripId ? trip : null;
  const root = useRef<HTMLElement>(null);

  return <section ref={root} className="tp-page report" aria-label={t('overview.title')}>
    <style>{overviewStyles}</style>
    <div className="tp-content">
      <header className="tp-head">
        <h1>{t('overview.title')}</h1>
        {trip && <label className="report-mode">
          <Ionicons name={active ? 'airplane-outline' : 'wallet-outline'} size={17} color="currentColor" />
          <span>{active?.name ?? t('overview.wallet')}</span>
          <Ionicons name="chevron-down" size={14} color="currentColor" />
          <select aria-label={t('report.mode')} value={active?.id ?? ''}
            onChange={event => router.setParams({ tripId: event.target.value || undefined })}>
            <option value="">{t('overview.wallet')}</option>
            <option value={trip.id}>{trip.name}</option>
          </select>
        </label>}
      </header>
      {loading && transactions.length === 0 ? <p>{t('common.loading')}</p> : active
        ? <TravelReport key={active.id} trip={active} rows={transactions} />
        : <WalletReport rows={transactions} unresolved={unresolved} toTop={() => root.current?.scrollTo({ top: 0 })} />}
    </div>
  </section>;
}

function WalletReport({ rows, unresolved, toTop }: { rows: Entry[]; unresolved: FundEntryRow[]; toTop: () => void }) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { spheres } = useSpheres();
  const [home, setHome] = useState('RUB');
  const [today, setToday] = useState(() => startOfDay(Date.now()));
  const [period, setPeriod] = useState<Period>('month');
  const [month, setMonth] = useState<number | null>(null);
  const [skipTrips, setSkipTrips] = useState(false);
  const [sphereId, setSphereId] = useState<string | null>(null);
  const [filters, setFilters] = useState(false);
  const sphere = spheres.find(s => s.id === sphereId) ?? null;
  useFocusEffect(useCallback(() => {
    let open = true;
    getSetting('base_currency').then(code => { if (open && code) setHome(code); });
    const refresh = () => setToday(startOfDay(Date.now()));
    refresh();
    document.addEventListener('visibilitychange', refresh);
    const timer = setInterval(refresh, 60_000);
    return () => {
      open = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []));
  const calendar = period === 'month';
  const selected = month ?? startOfMonth(today);
  const data = useMemo(() => spendingReport(rows, spheres, home, period, calendar ? selected : today,
    { sphere: sphere?.id ?? null, skipTrips }), [rows, spheres, home, period, selected, today, calendar, sphere, skipTrips]);
  const date = (d: number) => formatDay(d, i18n.language);
  const cash = (n: number) => formatAmount(n, home);
  const pending = unresolved.filter(entry => entry.spent_at >= data.from && entry.spent_at < data.to && (!sphere || sphere.id === MAJOR_SPHERE_ID));
  const incompleteComparison = pending.length > 0 || unresolved.some(entry => entry.spent_at >= data.before && entry.spent_at < data.from && (!sphere || sphere.id === MAJOR_SPHERE_ID));
  const prev = incompleteComparison ? null : data.percent;
  const filtered = skipTrips || !!sphere;
  const largest = pending.length ? null : data.biggest;

  return <>
    <div className="report-tabs">
      {(['month', 30, 7, 1] as const).map(n =>
        <button key={n} aria-pressed={period === n} onClick={() => setPeriod(n)}>
          {n === 1 ? t('common.today') : n === 'month' ? t('report.month') : t('report.days', { count: n })}
        </button>)}
    </div>
    <div className="report-line report-range">
      {calendar ? <MonthNav month={selected} onChange={setMonth} /> :
        <span>{date(data.from)}{period !== 1 && ' — ' + date(today)}</span>}
      <button className="report-filter" aria-label={t('report.filters')} aria-expanded={filters} onClick={() => setFilters(!filters)}>
        <Ionicons name="options-outline" size={18} color="currentColor" />
        {t('report.filters')}{filtered && ' · ' + (Number(skipTrips) + Number(!!sphere))}
      </button>
    </div>
    {filters && <div className="report-tools">
      <label><input type="checkbox" checked={skipTrips} onChange={e => setSkipTrips(e.target.checked)} />
        {t('report.noTrips')}</label>
      <select aria-label={t('overview.bySphere')} value={sphere?.id ?? ''} onChange={e => setSphereId(e.target.value || null)}>
        <option value="">{t('report.allSpheres')}</option>
        {spheres.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </div>}
    {pending.length > 0 && <section className="report-section" role="status">
      <h2>{t('fundReport.unresolvedTitle')} · {pending.length}</h2>
      <p>{t('fundReport.overviewUnresolved')}</p>
      {pending.map(entry => <button key={entry.id} className="report-line" onClick={() => router.push({ pathname: '/fund/entry', params: { fundId: entry.fund_id, entryId: entry.id } })}>
        <span>{entry.note || t('funds.spend')}<small>{date(entry.spent_at)}</small></span><b>{t('fundReport.indicateShare')} ›</b>
      </button>)}
    </section>}
    <div className="report-summary">
      <p><span>{t('overview.expense')}</span>{skipTrips && ' · ' + t('report.noTrips')}{sphere && ' · ' + sphere.name}</p>
      <div className="report-amount" data-testid="report-total">{cash(data.total)}</div>
      {!calendar && !incompleteComparison && <p>{prev == null ? t('report.noComparison') : <>
        <b className={prev > 0 ? 'up' : prev < 0 ? 'down' : ''}>
          {prev ? (prev > 0 ? '↑ ' : '↓ ') + Math.abs(prev) + '%' : t('report.flat')}
        </b>{' '}{t('report.vs')} {date(data.before)}{period !== 1 && ' — ' + date(data.from - 1)}
      </>}</p>}
      {(data.missing || data.missingBefore) && <p className="up">{t('analytics.ratesMissing')}</p>}
    </div>
    {period !== 1 && <DayChart calendar={calendar} key={JSON.stringify([period, data.from, skipTrips, sphere?.id])}
      days={data.series} rows={data.current} currency={home} />}
    <div className="report-pair">
      <div>{period === 1 ? t('analytics.transactions') : t('analytics.perDay')}
        <strong>{period === 1 ? data.current.length : cash(data.average)}</strong></div>
      <div>{t('analytics.avgCheck')}<strong>{data.count ? cash(data.total / data.count) : '—'}</strong></div>
    </div>
    {calendar && !incompleteComparison && <SpendingInsights key={selected} month={selected} today={today} rows={rows}
      unresolved={!sphere || sphere.id === MAJOR_SPHERE_ID ? unresolved : []}
      home={home} filter={{ sphere: sphere?.id ?? null, skipTrips }} />}
    <Breakdown categories={data.categories} spheres={data.spheres} rows={data.current} currency={home} />
    {!incompleteComparison && data.changes.length > 0 && <section className="report-section">
      <h2>{t('report.changes')}</h2>
      <p>{t('report.vs')} {date(data.before)}{period !== 1 && ' — ' + date(data.from - 1)}</p>
      {data.changes.map(({ category: c, amount }) =>
        <div key={c.categoryId} className="report-change">
          <div className="report-line">
            <span>{categoryLabel(category(c), t)}</span>
            <b className={amount > 0 ? 'up' : 'down'}>{amount > 0 ? '+' : '−'}{cash(Math.abs(amount))}</b>
          </div>
          <div><i style={{ width: Math.abs(amount / data.changes[0].amount) * 100 + '%',
            background: amount > 0 ? 'var(--accent)' : 'var(--positive)' }} /></div>
        </div>)}
    </section>}
    {period !== 1 && data.count > 0 && <Weekdays totals={data.weekdays} currency={home} />}
    {data.current.length > 0 && <section className="report-section">
      <h2>{t('report.activity')}</h2>
      <div className="report-line"><span>{t('report.count')}</span><b>{data.current.length}</b></div>
      {!pending.length && !calendar && period !== 1 && <div className="report-line"><span>{t('report.free')}</span><b>{data.freeDays}</b></div>}
      {largest && <button className="report-line" onClick={() => router.push(entryRoute(largest.row))}>
        <span>{t('report.biggest')}<small>{date(largest.row.spent_at)} · {categoryLabel({
          name: largest.row.category_name, is_default: largest.row.category_is_default,
        }, t)}</small></span>
        <b>{cash(largest.value)} ›</b>
      </button>}
    </section>}
    {calendar && !filtered && selected === startOfMonth(today) && <RecurringPayments rows={rows} today={today} />}
    <Statement unresolved={unresolved} month={calendar ? selected : null} from={data.from} to={data.to} rows={rows} spheres={spheres} home={home}
      pick={value => { setMonth(value); toTop(); }} />
  </>;
}

function DayChart({ days, rows, currency, calendar }: {
  days: DayStat[]; rows: Entry[]; currency: string; calendar?: boolean;
}) {
  const { i18n, t } = useTranslation();
  const [selected, select] = useState<number | null>(null);
  const [grid, setGrid] = useState(false);
  const drag = useRef<{ start: number; moved: boolean } | null>(null);
  const peak = days.reduce((best, d) => d.total >= best.total ? d : best);
  const current = days.find(d => d.day === selected);
  const label = (day: number) => formatDay(day, i18n.language);
  return <>
    {calendar && <div className="chart-choice">
      <button aria-pressed={!grid} onClick={() => setGrid(false)}>{t('insights.bars')}</button>
      <button aria-pressed={grid} onClick={() => setGrid(true)}>{t('insights.calendar')}</button>
    </div>}
    {grid ? <div className="report-grid" role="group" aria-label={t('insights.calendar')}>
      {Array.from({ length: 7 }, (_, i) => <small key={i}>
        {new Date(2024, 0, i + 1).toLocaleDateString(i18n.language, { weekday: 'short' })}
      </small>)}
      {days.map((d, i) => <button key={d.day} aria-pressed={current === d}
        aria-label={label(d.day) + ', ' + formatAmount(d.total, currency)}
        style={{ gridColumnStart: i === 0 ? (new Date(d.day).getDay() + 6) % 7 + 1 : undefined,
          background: d.total > 0 ? `color-mix(in srgb,var(--accent) ${14 + 86 * d.total / peak.total}%,var(--paper))` : 'var(--wash)',
          color: d.total > peak.total * .57 ? 'var(--on-accent)' : 'var(--ink)' }}
        onClick={() => select(d === current ? null : d.day)}>{i + 1}</button>)}
    </div> : <div className="report-bars" role="group" aria-label={t('analytics.byDay')}
      style={{ touchAction: days.length <= 31 ? 'pan-y pinch-zoom' : 'auto' }}
      onPointerDown={event => {
        drag.current = null;
        if (!event.isPrimary || event.button !== 0 || days.length > 31) return;
        drag.current = { start: event.clientX, moved: false };
      }}
      onPointerCancel={() => { drag.current = null; }}
      onPointerMove={event => {
        if (!drag.current || !event.isPrimary || !(event.buttons & 1)) return;
        if (Math.abs(event.clientX - drag.current.start) < 5 && !drag.current.moved) return;
        drag.current.moved = true;
        const { left, width } = event.currentTarget.getBoundingClientRect();
        const index = Math.floor((event.clientX - left) / width * days.length);
        select(days[Math.max(0, Math.min(days.length - 1, index))].day);
      }}>
      {days.map(d => <button key={d.day} aria-pressed={current === d}
        aria-label={label(d.day) + ', ' + formatAmount(d.total, currency)}
        onClick={event => {
          if (!event.detail || !drag.current?.moved) select(current === d ? null : d.day);
          drag.current = null;
        }}>
        <i className={(current ?? peak) === d && d.total ? 'peak' : ''}
          style={{ height: (peak.total ? d.total / peak.total * 100 : 0) + '%' }} />
      </button>)}
    </div>}
    <div className="report-line report-axis">
      <span>{label(days[0].day)}</span>
      <button disabled={!current && !peak.total} aria-expanded={!!current}
        onClick={() => select(current ? null : peak.day)}>
        {current || peak.total ? label((current ?? peak).day) + ' · ' + formatAmount((current ?? peak).total, currency) : '—'}
        {!!peak.total && <Ionicons name={current ? 'chevron-up' : 'chevron-down'} size={13} color="currentColor" />}
      </button>
      <span>{label(days[days.length - 1].day)}</span>
    </div>
    {current && <Entries key={current.day} rows={rows.filter(row => startOfDay(row.spent_at) === current.day)} />}
  </>;
}

function Entries({ rows }: { rows: Entry[] }) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const [limit, setLimit] = useState(10);
  return <div className="report-entries">
    {!rows.length && <p>{t('expenses.empty')}</p>}
    {rows.slice(0, limit).map(row =>
      <button className="report-line" key={row.id} onClick={() => router.push(entryRoute(row))}>
        <span>{row.note || categoryLabel({ name: row.category_name, is_default: row.category_is_default }, t)}
          <small>{formatDay(row.spent_at, i18n.language)} · {formatTime(row.spent_at, i18n.language)}</small>
        </span>
        <b>{formatAmount(row.amount, row.currency)}</b>
      </button>)}
    {rows.length > limit && <button onClick={() => setLimit(limit + 20)}>{t('expenses.more')}</button>}
  </div>;
}

function Breakdown({ categories, spheres, rows, currency }: {
  categories: CategoryStat[]; spheres?: SphereStat[]; rows: Entry[]; currency: string;
}) {
  const { t } = useTranslation();
  const [scope, setScope] = useState(false);
  const [open, setOpen] = useState<string>();
  const items = scope && spheres ? spheres : categories;
  return <section className="report-breakdown">
    {spheres ? <div className="report-toggle">
      {[false, true].map(choice => <button key={String(choice)} aria-pressed={choice === scope}
        onClick={() => { setScope(choice); setOpen(undefined); }}>
        {t(choice ? 'overview.bySphere' : 'analytics.byCategory')}
      </button>)}
    </div> : <h2>{t('analytics.byCategory')}</h2>}
    {!items.length ? <p>{t(rows.length ? 'report.noExpenses' : 'report.empty')}</p> : <div className="report-strip">
      {items.map((item, i) => <i key={i} style={{ flex: item.share, background: palette[i % palette.length] }} />)}
    </div>}
    {items.map((item, i) => {
      const isCat = 'categoryId' in item;
      const key = isCat ? 'c' + item.categoryId : JSON.stringify(item.sphereId);
      const color = palette[i % palette.length];
      return <div key={key}>
        <button className="report-line report-item" aria-expanded={open === key}
          onClick={() => setOpen(open === key ? undefined : key)}>
          <span className="report-icon" style={{ color }}>
            <Ionicons name={(item.icon || 'pricetag-outline') as keyof typeof Ionicons.glyphMap} size={19} color="currentColor" />
          </span>
          <span>{isCat ? categoryLabel(category(item), t) : item.name ?? t('overview.noSphere')}
            {isCat && <small>{item.count} · {t('report.avg')} {formatAmount(item.avg, currency)}</small>}
          </span>
          <b>{formatAmount(item.total, currency)}<small>{Math.round(item.share * 100)}%</small></b>
          <Ionicons name={open === key ? 'chevron-up' : 'chevron-down'} size={14} color="var(--sub)" />
        </button>
        {open === key && <Entries rows={rows.filter(row => isCat
          ? row.category_id === item.categoryId : row.sphere_id === item.sphereId)} />}
      </div>;
    })}
  </section>;
}

function Weekdays({ totals, currency }: { totals: number[]; currency: string }) {
  const { t, i18n } = useTranslation();
  const max = Math.max(...totals);
  const [pick, setPick] = useState<number>();
  const selected = pick ?? totals.indexOf(max);
  const date = (i: number, weekday: 'long' | 'short') =>
    new Date(2024, 0, 1 + i).toLocaleDateString(i18n.language, { weekday });
  return <section className="report-section">
    <h2>{t('analytics.byWeekday')}</h2>
    <p>{date(selected, 'long')} · {formatAmount(totals[selected], currency)}</p>
    <div className="report-bars report-week">
      {totals.map((v, i) => <button key={i} aria-pressed={i === selected} onClick={() => setPick(i)}>
        <i className={i === selected ? 'peak' : ''} style={{ height: (max ? v / max * 70 : 0) + '%' }} />
        {date(i, 'short')}
      </button>)}
    </div>
  </section>;
}

function Statement({ rows, unresolved, spheres, home, month, from, to, pick }: {
  unresolved: FundEntryRow[];
  rows: Entry[]; spheres: SphereRow[]; home: string; month: number | null; from: number; to: number; pick: (month: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const deposits = useOwnDeposits(home);
  const [metric, setMetric] = useState('expense');
  const saved = useMemo(() => savedByMonth(deposits), [deposits]);
  const m = useMemo(() => {
    const own = deposits.reduce((sum, d) => sum + (d.spent_at >= from && d.spent_at < to ? d.amount : 0), 0);
    return computeMonthlyOverview(startOfMonth(from),
      rows.filter(r => r.spent_at >= from && r.spent_at < to), spheres, home, own);
  }, [rows, from, to, spheres, home, deposits]);
  const showMonths = month != null;
  const history = useMemo(() => showMonths ? computeMonthlyHistory(rows, home, saved).slice(-12) : [],
    [rows, home, saved, showMonths]);
  const selected = metric.startsWith('s:') && !spheres.some(s => s.id === metric.slice(2)) ? 'expense' : metric;
  const values = history.map(h => selected === 'expense' || selected === 'income' || selected === 'saved'
    ? h[selected] : h.bySphere.get(selected.slice(2)) ?? 0);
  const index = history.findIndex(h => h.month === month);
  const incompleteTrend = selected !== 'income' && selected !== 'saved' && unresolved.some(entry =>
    index > 0 && entry.spent_at >= history[index - 1].month && entry.spent_at < addMonths(history[index].month, 1));
  const diff = !incompleteTrend && index > 0 && addMonths(history[index - 1].month, 1) === month
    ? values[index] - values[index - 1] : null;
  const max = Math.max(1, ...values.map(Math.abs));
  const cash = (n: number) => formatAmount(n, home);

  return <>
    <section className="report-section">
      <h2>{t(month != null ? 'report.fullMonth' : 'report.flow')}</h2>
      <p>{month != null ? formatMonth(month, i18n.language) :
        formatDay(from, i18n.language) + (startOfDay(to - 1) === from ? '' : ' — ' + formatDay(to - 1, i18n.language))}
        {' · '}{t('report.unfiltered')}</p>
      {(['income', 'expense', 'saved'] as const).map(key =>
        <div className="report-line" key={key}><span>
          {t('overview.' + key)}
          {key === 'saved' && <small>{t('fundReport.savingBasis', { currency: home })}</small>}
        </span><b>{cash(m[key])}</b></div>)}
      {m.savingsRate !== null && <div className="report-line">
        <span>{t('overview.savingsRate')}</span><b>{Math.round(m.savingsRate * 100)}%</b>
      </div>}
      {m.hasUnconverted && <p className="up">{t('analytics.ratesMissing')}</p>}
      {m.byIncomeCategory.length > 0 && <h3>{t('overview.incomeBySource')}</h3>}
      {m.byIncomeCategory.map(c => <div key={c.categoryId} className="report-line">
        <span>{categoryLabel(category(c), t)}<small>{c.count} × {cash(c.avg)}</small></span><b>{cash(c.total)}</b>
      </div>)}
      {month != null && m.bySphere.length > 0 && <h3>{t('overview.bySphere')}</h3>}
      {month != null && m.bySphere.map(s => <div key={JSON.stringify(s.sphereId)} className="report-line">
        <span>{s.name ?? t('overview.noSphere')}
          <small>{cash(s.avgPerDay)} / {t('overview.day')}</small>
          {s.dailyLimit != null && <small>{t('overview.limit')} · {cash(s.dailyLimit)} / {t('overview.day')}</small>}
        </span>
        <b>{cash(s.total)}{s.monthlyLimit != null && <small>{t('overview.limit')} · {cash(s.monthlyLimit)}</small>}
          {s.overLimit && <small className="up">{t('overview.overLimit')}</small>}</b>
      </div>)}
    </section>
    {history.length > 1 && <section className="report-section">
      <h2>{t('overview.trends')}</h2>
      <select aria-label={t('overview.trends')} value={selected} onChange={e => setMetric(e.target.value)}>
        {['expense', 'income', 'saved'].map(k => <option key={k} value={k}>{t('overview.' + k)}</option>)}
        {spheres.map(s => <option key={s.id} value={'s:' + s.id}>{s.name}</option>)}
      </select>
      {diff != null && <p>{diff > 0 && '+'}{cash(diff)} · {t('report.vsMonth')}</p>}
      {history.map((h, i) => <button key={h.month} className="report-line report-history"
        aria-pressed={month === h.month} onClick={() => pick(h.month)}>
        <i style={{ background: values[i] < 0 ? 'var(--negative)' : 'var(--accent)',
          width: Math.abs(values[i]) / max * 100 + '%' }} />
        <span>{formatMonth(h.month, i18n.language)}</span><b>{cash(values[i])}</b>
      </button>)}
    </section>}
  </>;
}

function TravelReport({ trip, rows }: { trip: TripRow; rows: Entry[] }) {
  const { t } = useTranslation();
  const expenses = useMemo(() => rows.filter(r => r.trip_id === trip.id && r.type === 'expense'), [rows, trip.id]);
  const stats = useMemo(() => computeTripStats(trip, expenses), [trip, expenses]);
  const [cumulative, setCumulative] = useState(false);
  const cash = (n: number) => formatAmount(n, stats.base);
  const series = cumulative ? stats.cumulative : stats.byDay;
  return <>
    <div className="report-summary">
      <p>{trip.name} · {t('analytics.spent')}</p>
      <div className="report-amount">{stats.hasUnconverted && '≥ '}{cash(stats.total)}</div>
      {stats.budget != null && <p>{t('analytics.budget')} · {cash(stats.budget)}</p>}
      {stats.remaining != null && <p className={stats.overBudget ? 'up' : 'down'}>
        {t(stats.overBudget ? 'analytics.overBudget' : 'analytics.remaining')} · {stats.hasUnconverted && (stats.overBudget ? '≥ ' : '≤ ')}{cash(Math.abs(stats.remaining))}
      </p>}
      {stats.dailyAllowance != null && !stats.hasUnconverted && <p>
        {t('analytics.dailyAllowance', { amount: cash(stats.dailyAllowance), days: stats.daysLeft })}
      </p>}
      {stats.hasUnconverted && <p className="up">{t('analytics.ratesMissing')}</p>}
    </div>
    {!!series.length && <>
      <div className="report-toggle">
        {[false, true].map(choice => <button key={String(choice)} aria-pressed={choice === cumulative}
          onClick={() => setCumulative(choice)}>{t(choice ? 'analytics.cumulative' : 'analytics.byDay')}</button>)}
      </div>
      <DayChart key={String(cumulative)} days={series} rows={expenses} currency={stats.base} />
    </>}
    <div className="report-pair">
      <div>{t('analytics.perDay')}<strong>{cash(stats.avgPerDay)}</strong></div>
      <div>{t('analytics.transactions')}<strong>{stats.count}</strong></div>
      <div>{t('analytics.avgCheck')}<strong>{cash(stats.avgTransaction)}</strong></div>
      <div>{t('analytics.biggest')}<strong>{cash(stats.maxTransaction)}</strong></div>
    </div>
    <Breakdown categories={stats.byCategory} rows={expenses} currency={stats.base} />
    {stats.byCurrency.length > 0 && <section className="report-section">
      <h2>{t('analytics.byCurrency')}</h2>
      {stats.byCurrency.map(c => <div className="report-line" key={c.currency}>
        <span>{formatAmount(c.amountOriginal, c.currency)} · {c.count}</span><b>{cash(c.amountBase)}</b>
      </div>)}
    </section>}
  </>;
}
