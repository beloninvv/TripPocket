import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';

import type { FundEntryRow, SphereRow, TripRow } from '../db/types';
import { useActiveTrip, useSpheres, useTransactions, useWalletReport } from '../hooks/data';
import { entryRoute, MAJOR_SPHERE_ID } from '../lib/fund';
import { categoryLabel } from '../lib/category';
import { formatAmount } from '../lib/currencies';
import { addMonths, formatDay, formatMonth, formatTime, startOfDay, startOfMonth } from '../lib/date';
import type { TransactionWithCategory as Entry } from '../repositories/transactionsRepo';
import {
  computeMonthlyHistory, computeMonthlyOverview, computeTripStats, savedByMonth,
  type CategoryStat, type DayStat, type MonthlyOverview, type SphereStat,
} from '../services/analytics';
import { overviewRange, spendingReport, type Period } from '../services/spendingReport';
import { RecurringPayments, SpendingInsights } from './SpendingInsights';
import { ringColor, shareText, SpendingRing } from './SpendingRing';
import { MonthNav, ProfileButton } from './WalletUI';
import { overviewStyles } from './overviewStyles';

const palette = ['#168369', '#c27430', '#497cb7', '#8092c9', '#cb8492', '#a8af70', '#a78ace'];
const category = (c: CategoryStat) => ({ name: c.name, is_default: c.isDefault });

export default function WebOverview() {
  const { t } = useTranslation();
  const router = useRouter();
  const { tripId } = useLocalSearchParams<{ tripId?: string }>();
  const { trip, loading: tripLoading } = useActiveTrip();
  const active = trip && trip.id === tripId ? trip : null;
  const root = useRef<HTMLElement>(null);
  const [detailed, setDetailed] = useState(false);
  const [filters, setFilters] = useState(false);
  const [skipTrips, setSkipTrips] = useState(false);
  const [skipMajor, setSkipMajor] = useState(false);
  const { spheres } = useSpheres();
  const [sphereId, setSphereId] = useState('');
  const sphere = spheres.find(item => item.id === sphereId);
  const filtering = skipTrips || skipMajor || !!sphere;
  const showDetails = (value: boolean) => {
    setDetailed(value);
    setFilters(false);
    root.current?.scrollTo({ top: 0 });
  };

  return <section ref={root} className="tp-page report" aria-label={t('overview.title')}>
    <style>{overviewStyles}</style>
    <div className="tp-content">
      <header className="tp-head report-head">
        <div className="report-heading">
          {detailed && !active && <button className="report-circle" aria-label={t('appleReport.back')}
            onClick={() => showDetails(false)}>
            <Ionicons name="chevron-back" size={21} color="currentColor" />
          </button>}
          <h1>{t(detailed && !active ? 'appleReport.details' : 'overview.title')}</h1>
        </div>
        <div className="report-head-actions">
          {!active && <button className="report-circle report-filter" aria-label={t('report.filters')}
            aria-expanded={filters} aria-controls="report-filters" data-active={filtering}
            onClick={() => setFilters(!filters)}>
            <Ionicons name="options-outline" size={20} color="currentColor" />
            {filtering && <i aria-hidden="true" />}
          </button>}
          <ProfileButton />
        </div>
      </header>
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
      {tripId && tripLoading && !trip ? <p>{t('common.loading')}</p> : active
        ? <TravelReport key={active.id} trip={active} />
        : <WalletReport detailed={detailed}
          filters={filters} sphere={sphere} spheres={spheres} setSphereId={setSphereId} skipTrips={skipTrips} skipMajor={skipMajor}
          setSkipTrips={setSkipTrips} setSkipMajor={setSkipMajor}
          showDetails={showDetails} toTop={() => root.current?.scrollTo({ top: 0 })} />}
    </div>
  </section>;
}

function WalletReport({ toTop, detailed, filters, sphere, spheres, setSphereId, skipTrips, skipMajor,
  setSkipTrips, setSkipMajor, showDetails }: {
  toTop: () => void;
  sphere?: SphereRow; spheres: SphereRow[]; setSphereId: (id: string) => void;
  detailed: boolean; filters: boolean; skipTrips: boolean; skipMajor: boolean;
  setSkipTrips: (value: boolean) => void; setSkipMajor: (value: boolean) => void;
  showDetails: (value: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const [today, setToday] = useState(() => startOfDay(Date.now()));
  const [period, setPeriod] = useState<Period>('month');
  const [month, setPickedMonth] = useState<number | null>(null);
  useFocusEffect(useCallback(() => {
    const refresh = () => setToday(startOfDay(Date.now()));
    refresh();
    document.addEventListener('visibilitychange', refresh);
    const timer = setInterval(refresh, 60_000);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []));
  const calendar = period === 'month';
  const currentMonth = startOfMonth(today);
  const selected = month ?? currentMonth;
  const setMonth = (next: number) => setPickedMonth(next === currentMonth ? null : next);
  const wallet = useWalletReport(overviewRange(period, selected, today, detailed));
  const { transactions: rows = [], unresolved = [], deposits = [], home = 'RUB' } = wallet ?? {};
  const includesFunds = !skipMajor && (!sphere || sphere.id === MAJOR_SPHERE_ID);
  const reportRows = useMemo(() => skipMajor ? rows.filter(row => row.sphere_id !== MAJOR_SPHERE_ID) : rows,
    [rows, skipMajor]);
  const data = useMemo(() => spendingReport(reportRows, spheres, home, period, calendar ? selected : today,
    { sphere: sphere?.id ?? null, skipTrips }), [reportRows, spheres, home, period, selected, today, calendar, skipTrips, sphere]);
  const statement = useMemo(() => {
    const own = deposits.reduce((sum, entry) => sum +
      (entry.spent_at >= data.from && entry.spent_at < data.to ? entry.amount : 0), 0);
    return computeMonthlyOverview(startOfMonth(data.from),
      rows.filter(row => row.spent_at >= data.from && row.spent_at < data.to), spheres, home, own);
  }, [rows, spheres, home, deposits, data.from, data.to]);
  const date = (d: number) => formatDay(d, i18n.language);
  const cash = (n: number) => formatAmount(n, home);
  const pending = unresolved.filter(entry => includesFunds && entry.spent_at >= data.from && entry.spent_at < data.to);
  const incompleteComparison = pending.length > 0 || (includesFunds && unresolved.some(entry =>
    entry.spent_at >= data.before && entry.spent_at < data.from));
  const prev = incompleteComparison ? null : data.percent;
  const filterLabel = [sphere?.name, skipTrips && t('report.noTrips'), skipMajor && t('appleReport.noMajor')].filter(Boolean).join(' · ');
  const filtered = !!filterLabel;
  const largest = pending.length ? null : data.biggest;
  const rangeKey = JSON.stringify([period, data.from, skipTrips, skipMajor, sphere?.id]);

  if (!wallet) return <p role="status">{t('common.loading')}</p>;

  return <>
    {filters && <section id="report-filters" className="report-tools" aria-label={t('report.filters')}>
      <label><input type="checkbox" checked={skipTrips} onChange={e => setSkipTrips(e.target.checked)} />
        <span>{t('report.noTrips')}</span></label>
      <label><input type="checkbox" checked={skipMajor} onChange={e => {
        if (e.target.checked && sphere?.id === MAJOR_SPHERE_ID) setSphereId('');
        setSkipMajor(e.target.checked);
      }} />
        <span>{t('appleReport.noMajor')}</span></label>
      <label>{t('add.sphere')}
        <select value={sphere?.id ?? ''} aria-label={t('add.sphere')} onChange={event => {
          if (event.target.value === MAJOR_SPHERE_ID) setSkipMajor(false);
          setSphereId(event.target.value);
        }}>
          <option value="">{t('report.allSpheres')}</option>
          {spheres.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
    </section>}
    <div className="report-tabs" role="group" aria-label={t('appleReport.period')}>
      {(['month', 30, 7, 1] as const).map(n =>
        <button key={n} aria-pressed={period === n} onClick={() => setPeriod(n)}>
          {n === 1 ? t('common.today') : n === 'month' ? t('report.month') : t('report.days', { count: n })}
        </button>)}
    </div>
    {pending.length > 0 && <section className="report-section report-warning" role="status">
      <h2>{t('fundReport.unresolvedTitle')} · {pending.length}</h2>
      <p>{t('appleReport.incomplete')}</p>
      {pending.map(entry => <button key={entry.id} className="report-line" onClick={() => router.push({ pathname: '/fund/entry', params: { fundId: entry.fund_id, entryId: entry.id } })}>
        <span>{entry.note || t('funds.spend')}<small>{date(entry.spent_at)}</small></span><b>{t('fundReport.indicateShare')} ›</b>
      </button>)}
    </section>}
    {!detailed ? <>
      <section className="report-chart-card" aria-label={t('payment.totals')}>
        <div className="report-line report-range">
          <span>{t('payment.totals')}</span>
          {calendar ? <MonthNav month={selected} onChange={setMonth} /> :
            <span>{date(data.from)}{period !== 1 && ' — ' + date(today)}</span>}
        </div>
        <div className="report-amount" data-testid="report-total">{cash(data.total)}</div>
        {filtered && <p className="report-active-filters">{filterLabel}</p>}
        {(data.missing || statement.hasUnconverted) && <p className="up" role="status">{t('analytics.ratesMissing')}</p>}
        {period !== 1 && <DayChart key={rangeKey}
          days={data.series} rows={data.current} currency={home} />}
      </section>
      <section className="report-totals" aria-label={t('report.flow')}>
        <div><span>{t('overview.income')}</span><strong data-testid="report-income">{cash(statement.income)}</strong></div>
        <div title={t('fundReport.savingBasis', { currency: home })}>
          <span>{t('overview.saved')}</span><strong className={statement.saved >= 0 ? 'down' : 'up'} data-testid="report-saved">{cash(statement.saved)}</strong>
        </div>
        {filtered && <p>{t('appleReport.fullPeriod')}</p>}
      </section>
      <Breakdown categories={data.categories} spheres={data.spheres} rows={data.current} currency={home} />
      <button className="report-details" onClick={() => showDetails(true)}>
        {t('appleReport.details')}<Ionicons name="chevron-forward" size={18} color="currentColor" />
      </button>
    </> : <div className="report-detail-content">
      <div className="report-line report-range">
        {calendar ? <MonthNav month={selected} onChange={setMonth} /> :
          <span>{date(data.from)}{period !== 1 && ' — ' + date(today)}</span>}
        {filtered && <span>{filterLabel}</span>}
      </div>
      <section className="report-section report-detail-summary">
        <h2>{t('payment.totals')}</h2>
        <div className="report-amount">{cash(data.total)}</div>
        {!calendar && !incompleteComparison && <p>{prev == null ? t('report.noComparison') : <>
          <b className={prev > 0 ? 'up' : prev < 0 ? 'down' : ''}>
            {prev ? (prev > 0 ? '↑ ' : '↓ ') + Math.abs(prev) + '%' : t('report.flat')}
          </b>{' '}{t('report.vs')} {date(data.before)}{period !== 1 && ' — ' + date(data.from - 1)}
        </>}</p>}
        {(data.missing || data.missingBefore) && <p className="up" role="status">{t('analytics.ratesMissing')}</p>}
        <div className="report-pair">
          <div>{period === 1 ? t('analytics.transactions') : t('analytics.perDay')}
            <strong>{period === 1 ? data.current.length : cash(data.average)}</strong></div>
          <div>{t('analytics.avgCheck')}<strong>{data.count ? cash(data.total / data.count) : '—'}</strong></div>
        </div>
      </section>
      <Breakdown categories={data.categories} spheres={data.spheres} rows={data.current} currency={home}
        detailKey={rangeKey} />
      {period !== 1 && <section className="report-section">
        <h2>{t('analytics.byDay')}</h2>
        <DayChart calendar={calendar} key={rangeKey}
          days={data.series} rows={data.current} currency={home} />
      </section>}
      {calendar && !incompleteComparison && <SpendingInsights key={JSON.stringify([selected, skipMajor])} month={selected} today={today} rows={reportRows}
        unresolved={includesFunds ? unresolved : []} home={home} filter={{ sphere: sphere?.id ?? null, skipTrips }} />}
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
      {calendar && !filtered && selected === currentMonth && <RecurringPayments rows={rows} today={today} />}
      <Statement statement={statement} deposits={deposits} unresolved={unresolved}
        month={calendar ? selected : null} from={data.from} to={data.to} rows={rows} spheres={spheres} home={home}
        pick={value => { setMonth(value); toTop(); }} />
    </div>}
  </>;
}

function DayChart({ days, rows, currency, calendar }: {
  days: DayStat[]; rows: Entry[]; currency: string; calendar?: boolean;
}) {
  const { i18n, t } = useTranslation();
  const [selected, select] = useState<number | null>(null);
  const [grid, setGrid] = useState(false);
  const drag = useRef<{
    id: number; x: number; y: number; moved: boolean; previous: number | null;
  } | null>(null);
  const suppressClick = useRef(false);
  const peak = days.reduce((best, d) => d.total >= best.total ? d : best);
  const current = days.find(d => d.day === selected);
  const label = (day: number) => formatDay(day, i18n.language);
  const barLabels = useMemo(() => days.map(d =>
    formatDay(d.day, i18n.language) + ', ' + formatAmount(d.total, currency)), [days, currency, i18n.language]);
  function endDrag(event: PointerEvent<HTMLDivElement>, cancelled: boolean) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    if (cancelled && active.moved) select(active.previous);
    drag.current = null;
  }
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
        aria-label={barLabels[i]}
        style={{ gridColumnStart: i === 0 ? (new Date(d.day).getDay() + 6) % 7 + 1 : undefined,
          background: d.total > 0 ? `color-mix(in srgb,var(--accent) ${14 + 86 * d.total / peak.total}%,var(--paper))` : 'var(--wash)',
          color: d.total > peak.total * .57 ? 'var(--on-accent)' : 'var(--ink)' }}
        onClick={() => select(d === current ? null : d.day)}>{i + 1}</button>)}
    </div> : <div className="report-bars" role="group" aria-label={t('analytics.byDay')}
      style={{ touchAction: days.length <= 31 ? 'pan-y pinch-zoom' : 'auto' }}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        suppressClick.current = false;
        if (days.length > 31) return;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, previous: selected };
      }}
      onPointerUp={event => endDrag(event, false)}
      onPointerCancel={event => endDrag(event, true)}
      onLostPointerCapture={event => {
        // A child bar loses its implicit touch capture when the chart takes it.
        if (event.target === event.currentTarget) endDrag(event, true);
      }}
      onPointerMove={event => {
        const active = drag.current;
        if (!active || event.pointerId !== active.id || !(event.buttons & 1)) return;
        if (!active.moved) {
          const dx = Math.abs(event.clientX - active.x);
          const dy = Math.abs(event.clientY - active.y);
          if (Math.max(dx, dy) < 6) return;
          suppressClick.current = true;
          if (dy >= dx) { drag.current = null; return; }
          active.moved = true;
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        const { left, width } = event.currentTarget.getBoundingClientRect();
        const index = Math.floor((event.clientX - left) / width * days.length);
        select(days[Math.max(0, Math.min(days.length - 1, index))].day);
      }}>
      {days.map((d, i) => <button key={d.day} aria-pressed={current === d}
        aria-label={barLabels[i]}
        onClick={event => {
          if (!event.detail || !suppressClick.current) select(current === d ? null : d.day);
          suppressClick.current = false;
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

function Breakdown({ categories, spheres, rows, currency, detailKey }: {
  categories: CategoryStat[]; spheres?: SphereStat[]; rows: Entry[]; currency: string; detailKey?: string;
}) {
  const { t } = useTranslation();
  const [scope, setScope] = useState(false);
  const items = scope && spheres ? spheres : categories;
  return <section className="report-breakdown">
    <div className="report-breakdown-head">
      <h2>{t('appleReport.where')}</h2>
      {spheres ? <label className="report-group-select">
        <select aria-label={t('appleReport.groupBy')} value={scope ? 'spheres' : 'categories'}
          onChange={event => setScope(event.target.value === 'spheres')}>
          <option value="categories">{t('appleReport.categories')}</option>
          <option value="spheres">{t('appleReport.spheres')}</option>
        </select>
        <Ionicons name="chevron-down" size={14} color="currentColor" />
      </label> : <span>{t('analytics.byCategory')}</span>}
    </div>
    <BreakdownCard key={JSON.stringify([detailKey, scope])} items={items} rows={rows} currency={currency}
      spheres={scope} detailed={detailKey != null} />
  </section>;
}

function BreakdownCard({ items, rows, currency, spheres, detailed }: {
  items: (CategoryStat | SphereStat)[]; rows: Entry[]; currency: string; spheres: boolean; detailed: boolean;
}) {
  const { t } = useTranslation();
  const [selection, setSelection] = useState<{ id: string; expanded: boolean }>();
  const max = Math.max(1, ...items.map(item => item.total));
  const slices = items.map((item, i) => ({
    item,
    id: 'categoryId' in item ? 'c' + item.categoryId : JSON.stringify(item.sphereId),
    label: 'categoryId' in item ? categoryLabel(category(item), t) : item.name ?? t('overview.noSphere'),
    amount: formatAmount(item.total, currency),
    share: item.share,
    color: detailed ? ringColor(i) : palette[i % palette.length],
  }));
  return <div className="report-breakdown-card">
    {!items.length && <p className="report-empty">{t(rows.length ? 'report.noExpenses' : 'report.empty')}</p>}
    {detailed && <SpendingRing slices={slices} spheres={spheres} selectedId={selection?.id}
      onSelect={id => setSelection(selection?.id === id ? undefined : { id, expanded: false })} />}
    {slices.map(({ item, id, label, amount, share, color }) => {
      const active = selection?.id === id;
      const expanded = active && selection.expanded;
      return <div key={id}>
        <button className="report-item" aria-expanded={expanded} data-highlight={detailed && active}
          onClick={() => setSelection(expanded ? undefined : { id, expanded: true })}>
          <span className="report-icon" style={detailed ? { background: color, color: '#fff' } : { color }}>
            <Ionicons name={(item.icon || 'pricetag-outline') as keyof typeof Ionicons.glyphMap} size={20} color="currentColor" />
          </span>
          <span className="report-item-body">
            <span className="report-line"><span>{label}</span><b>{amount}</b></span>
            {detailed ? <small className="report-caption">
              {'categoryId' in item && <span>
                {t('appleReport.expenseCount', { count: item.count })}
                {item.count > 1 && <> · {t('report.avg')}{' '}
                  <span className="report-mean">{formatAmount(item.avg, currency)}</span>
                </>}
              </span>}
              <span className="report-share">{shareText(share)}</span>
            </small> : <span className="report-track"><i style={{ width: item.total / max * 100 + '%', background: color }} /></span>}
          </span>
        </button>
        {expanded && <Entries rows={rows.filter(row => 'categoryId' in item
          ? row.category_id === item.categoryId : row.sphere_id === item.sphereId)} />}
      </div>;
    })}
  </div>;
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

function Statement({ rows, unresolved, spheres, home, month, from, to, pick, statement: m, deposits }: {
  statement: MonthlyOverview;
  deposits: Pick<FundEntryRow, 'amount' | 'spent_at'>[];
  unresolved: FundEntryRow[];
  rows: Entry[]; spheres: SphereRow[]; home: string; month: number | null; from: number; to: number; pick: (month: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const [metric, setMetric] = useState('expense');
  const saved = useMemo(() => savedByMonth(deposits), [deposits]);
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
        </span>
        <b>{cash(s.total)}{s.monthlyLimit != null && <small>{t('overview.limit')} · {cash(s.monthlyLimit)}</small>}
          {s.monthlyLimit != null && s.total > s.monthlyLimit && <small className="up">{t('overview.overLimit')}</small>}</b>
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

function TravelReport({ trip }: { trip: TripRow }) {
  const { t } = useTranslation();
  const { transactions: expenses, loading } = useTransactions({ tripId: trip.id, type: 'expense' });
  const stats = useMemo(() => computeTripStats(trip, expenses), [trip, expenses]);
  const [cumulative, setCumulative] = useState(false);
  const cash = (n: number) => formatAmount(n, stats.base);
  const series = cumulative ? stats.cumulative : stats.byDay;
  if (loading && !expenses.length) return <p role="status">{t('common.loading')}</p>;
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
