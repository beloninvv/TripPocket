import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { FundEntryRow, FundRow } from '../db/types';
import { formatAmount } from '../lib/currencies';
import { personalShare } from '../lib/fund';
import { formatDayLabel, startOfDay } from '../lib/date';
import type { FundStats } from '../services/analytics';
import { HowItWorks } from './HowItWorks';

export function WebFundDetail({ fund, entries, stats, loading, changing, onToggleArchive }: {
  fund: FundRow | null;
  entries: FundEntryRow[];
  stats: FundStats | null;
  loading: boolean;
  changing: boolean;
  onToggleArchive: () => void;
}) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const money = (value: number) => formatAmount(value, fund?.currency ?? 'RUB');
  const source = (value: string | null) => t(`funds.source_${value ?? 'common'}`);
  const date = (timestamp: number) => new Date(timestamp).toLocaleDateString(i18n.language, {
    day: 'numeric', month: 'short', year: 'numeric',
  });
  const progress = fund?.goal != null && fund.goal > 0 && stats
    ? Math.max(0, Math.min(1, stats.own / fund.goal)) : 0;
  const days = useMemo(() => {
    const grouped = new Map<number, FundEntryRow[]>();
    for (const entry of [...entries].sort((a, b) => b.spent_at - a.spent_at || b.created_at - a.created_at || b.id.localeCompare(a.id))) {
      const day = startOfDay(entry.spent_at);
      const rows = grouped.get(day) ?? [];
      rows.push(entry);
      grouped.set(day, rows);
    }
    return [...grouped].map(([day, rows]) => ({ day, rows }));
  }, [entries]);
  const add = (type: 'deposit' | 'expense', returned = false) => {
    if (fund) router.push({ pathname: '/fund/entry', params: { fundId: fund.id, type, ...(returned ? { return: '1' } : {}) } });
  };

  return <section className="tp-page fund-detail" aria-label={fund?.name ?? t('funds.title')}>
    <style>{styles}</style>
    <div className="tp-content">
      <nav className="fd-nav">
        <button type="button" className="fd-back" aria-label={t('funds.title')} onClick={() => router.back()}>
          <Ionicons name="chevron-back" size={21} color="currentColor" />{t('funds.title')}
        </button>
        <HowItWorks topic="fund" />
      </nav>
      {!fund || !stats ? <div className="fd-empty" role="status">{t(loading ? 'common.loading' : 'common.empty')}</div> : <>
        <header className="fd-title-row">
          <h1 className="fd-title">{fund.name}</h1>
          {!fund.is_archived && <details className="fd-options">
            <summary aria-label={t('appleJournal.fundActions')}><Ionicons name="ellipsis-horizontal" size={22} color="currentColor" /></summary>
            <div className="fd-menu" onClick={event => event.currentTarget.closest('details')?.removeAttribute('open')}>
              <button type="button" aria-label={t('payment.return')} onClick={() => add('expense', true)}><Ionicons name="swap-horizontal-outline" size={19} color="currentColor" />{t('payment.return')}</button>
              <button type="button" aria-label={t('funds.editFund')} onClick={() => router.push({ pathname: '/fund/edit', params: { id: fund.id } })}>
                <Ionicons name="create-outline" size={19} color="currentColor" />{t('funds.editFund')}</button>
              <button type="button" aria-label={t('funds.archiveAction')} disabled={changing} onClick={onToggleArchive}>
                <Ionicons name="archive-outline" size={19} color="currentColor" />{t('funds.archiveAction')}</button>
            </div>
          </details>}
        </header>

        <section className="fd-hero" aria-label={t('funds.balance')}>
          <span className="fd-eyebrow">{t('funds.balance')}</span>
          <div className={`fd-balance${stats.balance < 0 ? ' negative' : ''}`}>{money(stats.balance)}</div>
          <span className="fd-currency">{fund.currency}</span>
        </section>
        {fund.is_archived ? <div className="fd-archive">
          <span>{t('funds.archived')}</span>
          <button type="button" aria-label={t('funds.restore')} disabled={changing} onClick={onToggleArchive}>
            <Ionicons name="arrow-undo-outline" size={18} color="currentColor" />{t('funds.restore')}
          </button>
        </div> : <div className="fd-actions">
          <button type="button" onClick={() => add('deposit')}>
            <Ionicons name="add" size={20} color="currentColor" /><span>{t('funds.deposit')}</span>
          </button>
          <button type="button" onClick={() => add('expense')}>
            <Ionicons name="remove" size={20} color="currentColor" /><span>{t('funds.spend')}</span>
          </button>
        </div>}

        <section className="fd-goal fd-card">
          <div className="fd-section-head"><h2>{t('fundReport.personalProgress')}</h2>
            {fund.goal != null && <span className="fd-percent">{Math.round(progress * 100)}%</span>}
          </div>
          <div className="fd-goal-numbers"><b>{money(stats.own)}</b>{fund.goal != null && <span>/ {money(fund.goal)}</span>}</div>
          {fund.goal != null && <div className="fd-progress" role="progressbar" aria-label={t('funds.myGoal')}
            aria-valuenow={progress * 100} aria-valuemin={0} aria-valuemax={100}
            aria-valuetext={`${money(stats.own)} / ${money(fund.goal)}`}>
            <span style={{ width: `${progress * 100}%` }} />
          </div>}
        </section>

        <BalanceHistory key={fund.id} entries={entries} currency={fund.currency} createdAt={fund.created_at} />

        <details className="fd-details fd-card">
          <summary><span>{t('appleJournal.fundDetails')}</span><Ionicons name="chevron-down" size={17} color="currentColor" /></summary>
          <div className="fd-detail-body">
            {fund.goal != null && <div className="fd-data-row"><span>{t(stats.goalLeft === 0 ? 'funds.goalDone' : 'funds.goalRemaining')}</span>
              {stats.goalLeft !== 0 && <b>{money(stats.goalLeft ?? 0)}</b>}</div>}
            {fund.target_date != null && <div className="fd-data-row"><span>{t('funds.targetDate')}</span><b>{date(fund.target_date)}</b></div>}
            {!fund.is_archived && stats.monthlyNeeded != null && stats.daysLeft != null && <div className="fd-plan">
              <h3>{t('funds.monthlyPlan')}</h3>
              <p>{t('funds.monthlyNeeded', { amount: money(Math.ceil(stats.monthlyNeeded)), days: stats.daysLeft })}</p>
            </div>}
            <p className="fd-goal-basis">{t('fundReport.goalBasis')}</p>
            <div className="fd-totals">
              <div><span>{t('funds.contributions')}</span><b>{money(stats.deposited)}</b></div>
              <div><span>{t('funds.spent')}</span><b>{money(stats.spent)}</b></div>
              {stats.returned > 0 && <div><span>{t('fundReport.returned')}</span><b>{money(stats.returned)}</b></div>}
              {(stats.unresolvedCount > 0 || stats.personalSpent !== stats.spent) && <div><span>{t('payment.totals')}</span><b>{stats.unresolvedCount ? '—' : money(stats.personalSpent)}</b></div>}
            </div>
            {fund.budget != null && <section className="fd-budget">
              <div className="fd-section-head"><h2>{t('funds.collected')}</h2></div>
              <div className="fd-goal-numbers"><b>{money(stats.deposited)}</b><span>/ {money(fund.budget)}</span></div>
              <div className="fd-progress budget" role="progressbar" aria-label={t('funds.collected')}
                aria-valuenow={fund.budget > 0 ? Math.max(0, Math.min(100, stats.deposited / fund.budget * 100)) : 0}
                aria-valuemin={0} aria-valuemax={100} aria-valuetext={`${money(stats.deposited)} / ${money(fund.budget)}`}>
                <span style={{ width: `${fund.budget > 0 ? Math.max(0, Math.min(100, stats.deposited / fund.budget * 100)) : 0}%` }} />
              </div>
              <p className="fd-goal-basis">{t('funds.spentOfBudget', { amount: money(stats.spent) })}</p>
            </section>}
            {stats.bySource.some(item => item.source !== 'me') && <section className="fd-sources">
              <div className="fd-section-head"><h2>{t('funds.bySource')}</h2></div>
              {stats.bySource.map((item, index) => <div className="fd-source" key={item.source ?? 'common'}>
                <span className={`fd-source-avatar tone-${index % 3}`} aria-hidden="true"><Ionicons name={item.source === 'me' ? 'person-outline' : 'people-outline'} size={17} color="currentColor" /></span>
                <span className="fd-source-name">{source(item.source)}</span>
                <div className="fd-source-money">
                  {item.deposited > 0 && <span className="positive">+{money(item.deposited)}</span>}
                  {item.spent > 0 && <span>−{money(item.spent)}</span>}
                  {item.returned > 0 && <span>{t('fundReport.returned')}: −{money(item.returned)}</span>}
                </div>
              </div>)}
            </section>}
          </div>
        </details>

        {stats.unresolvedCount > 0 && <details className="fd-details fd-card fd-unresolved">
          <summary><span>{t('fundReport.unresolvedTitle')}</span><span className="fd-count">{stats.unresolvedCount}</span></summary>
          <p className="fd-goal-basis">{t('fundReport.unresolvedHint')}</p>
        </details>}
        <section className="fd-history" aria-label={t('funds.history')}>
          <div className="fd-section-head"><h2>{t('funds.history')}</h2><span className="fd-count">{entries.length}</span></div>
          {entries.length === 0 ? <div className="fd-history-empty fd-card">
            <Ionicons name="receipt-outline" size={26} color="currentColor" /><p>{t('funds.noEntries')}</p>
          </div> : days.map(({ day, rows }) => <section className="fd-day" key={day}>
            <h3>{formatDayLabel(day, i18n.language, t('common.today'))}</h3>
            <div className="fd-entry-list">{rows.map(entry => {
              const deposit = entry.type === 'deposit';
              const returned = entry.is_return === 1;
              const share = !deposit && !returned ? personalShare(entry) : null;
              return <button type="button" className="fd-entry" key={entry.id} disabled={!!fund.is_archived}
                onClick={() => router.push({ pathname: '/fund/entry', params: { fundId: fund.id, entryId: entry.id } })}>
                <span className={`fd-entry-icon${deposit ? ' deposit' : ''}`} aria-hidden="true">
                  <Ionicons name={returned ? 'swap-horizontal-outline' : deposit ? 'arrow-down' : 'arrow-up'} size={21} color="currentColor" />
                </span>
                <span className="fd-entry-copy"><b>{entry.note || t(deposit ? 'funds.deposit' : returned ? 'fundReport.returned' : 'funds.spend')}</b>
                  {returned && entry.note ? <span>{t('fundReport.returned')}</span>
                    : entry.source !== 'me' && <span>{source(entry.source)}</span>}
                  {!deposit && !returned && share !== entry.amount && <span>{share == null ? t('fundReport.indicateShare') : t('fundReport.personalShare', { amount: money(share) })}</span>}
                </span>
                <span className={`fd-entry-amount${deposit ? ' positive' : ''}`}>{deposit ? '+' : '−'}{money(entry.amount)}</span>
              </button>;
            })}</div>
          </section>)}
        </section>
      </>}
    </div>
  </section>;
}

type ChartRange = 'all' | 'threeMonths' | 'month';
function BalanceHistory({ entries, currency, createdAt }: {
  entries: FundEntryRow[];
  currency: string;
  createdAt: number;
}) {
  const { t, i18n } = useTranslation();
  const gradient = useId().replace(/:/g, '');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [range, setRange] = useState<ChartRange>('all');
  const points = useMemo(() => {
    let balance = 0;
    return [...entries].sort((a, b) => a.spent_at - b.spent_at || a.created_at - b.created_at || a.id.localeCompare(b.id))
      .map(entry => {
        balance += entry.type === 'deposit' ? entry.amount : -entry.amount;
        return { entry, balance };
      });
  }, [entries]);
  const money = (value: number) => formatAmount(value, currency);
  const date = (timestamp: number) => new Date(timestamp).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' });
  const first = Math.min(createdAt, points[0]?.entry.spent_at ?? createdAt);
  const end = Math.max(Date.now(), points[points.length - 1]?.entry.spent_at ?? first);
  const rangeStart = new Date(end);
  const months = range === 'threeMonths' ? 3 : 1;
  // Clamp the day when the target month is shorter (e.g. March 31 -> February 28).
  const lastDay = new Date(rangeStart.getFullYear(), rangeStart.getMonth() - months + 1, 0).getDate();
  rangeStart.setDate(Math.min(rangeStart.getDate(), lastDay));
  rangeStart.setMonth(rangeStart.getMonth() - months);
  const start = range === 'all' ? first : Math.max(first, rangeStart.getTime());
  const visible = points.filter(point => point.entry.spent_at >= start);
  const previous = points.filter(point => point.entry.spent_at < start).at(-1);
  const opening = previous?.balance ?? 0;
  const selectedIndex = selectedId ? visible.findIndex(point => point.entry.id === selectedId) : -1;
  const index = selectedIndex >= 0 ? selectedIndex : visible.length - 1;
  const selected = visible[index];
  const displayedBalance = selected?.balance ?? opening;
  const displayedDate = selected?.entry.spent_at ?? end;
  const { high, low } = visible.reduce((limits, point) => ({
    high: Math.max(limits.high, point.balance), low: Math.min(limits.low, point.balance),
  }), { high: opening, low: opening });
  const spread = high - low || Math.max(1, Math.abs(high) * .1);
  const x = (timestamp: number) => 12 + (timestamp - start) / Math.max(1, end - start) * 416;
  const y = (balance: number) => high === low ? 91 : 150 - (balance - low) / spread * 118;
  // Keep the balance carried from earlier operations when narrowing the range.
  let line = `M12 ${y(opening)}`;
  for (const point of visible) line += ` H${x(point.entry.spent_at)} V${y(point.balance)}`;
  line += ' H428';
  const area = `${line} V166 H12 Z`;

  return <section className="fd-chart" aria-label={t('funds.balanceHistory')}>
    <div className="fd-section-head"><h2>{t('funds.balanceHistory')}</h2>
      <label className="fd-period"><select aria-label={t('appleJournal.chartRange')} value={range}
        onChange={event => { setRange(event.target.value as ChartRange); setSelectedId(null); }}>
        <option value="all">{t('funds.allTime')}</option>
        <option value="threeMonths">{t('appleJournal.threeMonths')}</option>
        <option value="month">{t('appleJournal.oneMonth')}</option>
      </select><Ionicons name="chevron-down" size={13} color="currentColor" /></label>
    </div>
    <div className="fd-card">
      {points.length === 0 ? <div className="fd-chart-empty"><svg viewBox="0 0 320 100" fill="none" aria-hidden="true">
        <path d="M0 83H320M0 45H320" stroke="var(--line)" strokeDasharray="3 6" />
        <path d="M16 82h68V67h63V44h72V22h85" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="304" cy="22" r="5" fill="var(--accent)" />
      </svg><p>{t('funds.chartEmpty')}</p></div> : <>
        <div className="fd-chart-reading" aria-live="polite"><b>{money(displayedBalance)}</b>
          <span>{t('funds.balanceAt', { date: date(displayedDate) })}</span>
        </div>
        <svg className="fd-chart-svg" viewBox="0 0 440 180" role="img"
          aria-label={`${t('funds.balanceHistory')}: ${money(points[points.length - 1].balance)}`}
          onPointerDown={event => {
            if (!visible.length) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const timestamp = start + Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * (end - start);
            const nearest = visible.reduce((a, b) => Math.abs(a.entry.spent_at - timestamp) < Math.abs(b.entry.spent_at - timestamp) ? a : b);
            setSelectedId(nearest.entry.id);
          }}>
          <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity=".23" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity=".015" />
          </linearGradient></defs>
          {[32, 91, 150].map(value => <line key={value} x1="12" y1={value} x2="428" y2={value} stroke="var(--line)" strokeDasharray="3 6" />)}
          <path d={area} fill={`url(#${gradient})`} />
          {low < 0 && high > 0 && <line x1="12" y1={y(0)} x2="428" y2={y(0)} stroke="var(--sub)" strokeDasharray="3 4" opacity=".55" />}
          <path d={line} fill="none" stroke="var(--accent)" strokeWidth="2.6" strokeLinejoin="round" />
          <line x1={x(displayedDate)} y1="23" x2={x(displayedDate)} y2="166" stroke="var(--accent)" strokeDasharray="3 4" opacity=".35" />
          <circle cx={x(displayedDate)} cy={y(displayedBalance)} r="6" fill="var(--surface)" stroke="var(--accent)" strokeWidth="2.5" />
        </svg>
        <div className="fd-chart-dates"><span>{date(start)}</span><span>{date(end)}</span></div>
        {visible.length > 1 && <input className="fd-chart-range" type="range" min={0} max={visible.length - 1} value={index} step={1}
          aria-label={t('funds.selectOperation')} aria-valuetext={`${date(displayedDate)}: ${money(displayedBalance)}`}
          onChange={event => setSelectedId(visible[Number(event.target.value)].entry.id)} />}
        {selected && <div className="fd-chart-operation"><span className={selected.entry.type === 'deposit' ? 'positive' : ''}>
          {selected.entry.type === 'deposit' ? '+' : '−'}{money(selected.entry.amount)}
        </span><span>{selected.entry.note || t(selected.entry.type === 'deposit' ? 'funds.deposit' : selected.entry.is_return === 1 ? 'fundReport.returned' : 'funds.spend')}</span></div>}
      </>}
    </div>
  </section>;
}

const styles = `
.fund-detail .fd-nav { min-height:43px; display:flex; align-items:center; justify-content:space-between; gap:4px; flex-wrap:wrap; padding-top:5px }
.fund-detail .fd-back { color:var(--accent); display:flex; align-items:center; gap:3px; font-size:15px; min-height:40px; margin-left:-5px }
.fund-detail .fd-title-row { display:flex; align-items:center; justify-content:space-between; gap:12px; margin:4px 0 17px }
.fund-detail .fd-title { font-size:clamp(28px,8vw,34px); font-weight:690; letter-spacing:-.054em; line-height:1.16; overflow-wrap:anywhere; min-width:0 }
.fund-detail .fd-options { position:relative; flex:none; z-index:2 }
.fund-detail .fd-options summary { display:grid; place-items:center; width:40px; height:40px; border-radius:50%; color:var(--accent); background:var(--glass); box-shadow:var(--depth),inset 0 0 0 1px var(--hair); list-style:none }
.fund-detail summary::-webkit-details-marker { display:none }
.fund-detail .fd-menu { position:absolute; top:48px; right:0; width:min(270px,75vw); padding:6px; border:1px solid var(--line); border-radius:19px; box-shadow:0 12px 35px #0e142428; background:var(--surface) }
.fund-detail .fd-menu button { display:flex; align-items:center; gap:10px; text-align:left; width:100%; min-height:48px; font-size:15px; padding:8px 11px; border-radius:13px }
.fund-detail .fd-menu button:hover { background:var(--wash) }
.fund-detail .fd-archive { display:flex; flex-wrap:wrap; gap:8px; align-items:center; justify-content:space-between; margin:14px 0 20px; font-size:15px; color:var(--sub) }
.fund-detail .fd-archive button { display:flex; gap:6px; align-items:center; padding:10px 15px; border-radius:24px; min-height:44px; color:var(--accent); background:var(--soft); font-weight:550 }
.fund-detail .fd-entry:disabled { opacity:1; cursor:default; color:var(--ink) }
.fund-detail .fd-hero { position:relative; isolation:isolate; overflow:hidden; min-height:164px; border-radius:26px; padding:23px 20px; display:flex; flex-direction:column; justify-content:center; background:linear-gradient(130deg,var(--soft),color-mix(in srgb,var(--accent) 15%,var(--surface))); box-shadow:inset 0 0 0 1px var(--hair) }
.fund-detail .fd-hero::before,.fund-detail .fd-hero::after { content:''; position:absolute; z-index:-1; pointer-events:none; width:125%; height:130%; left:18%; top:34%; border:1px solid color-mix(in srgb,var(--accent) 12%,transparent); border-radius:46% 65% 35% 50%; transform:rotate(-20deg); background:linear-gradient(160deg,color-mix(in srgb,var(--accent) 11%,transparent),transparent 80%); box-shadow:0 -15px 0 -1px color-mix(in srgb,var(--accent) 4%,transparent),0 -33px 0 -1px color-mix(in srgb,var(--accent) 4%,transparent),0 -54px 0 -1px color-mix(in srgb,var(--accent) 3%,transparent) }
.fund-detail .fd-hero::after { left:40%; top:49%; transform:rotate(-8deg); opacity:.65 }
.fund-detail .fd-eyebrow { color:var(--sub); font-size:15px }
.fund-detail .fd-balance { font-size:clamp(34px,10.5vw,43px); line-height:1.15; letter-spacing:-.052em; font-weight:650; margin:7px 0 0; overflow-wrap:anywhere }
.fund-detail .fd-currency { position:absolute; right:18px; top:16px; font-size:14px; color:var(--sub); letter-spacing:.04em }
.fund-detail .negative { color:var(--negative) }
.fund-detail .positive { color:var(--positive) }
.fund-detail .fd-actions { display:grid; grid-template-columns:1fr 1fr; gap:10px; margin:13px 0 20px }
.fund-detail .fd-actions button { min-height:46px; border-radius:28px; display:flex; justify-content:center; align-items:center; gap:7px; font-size:16px; font-weight:610; color:var(--on-accent); background:var(--accent); padding:10px }
.fund-detail .fd-actions button + button { color:var(--accent); background:var(--soft) }
.fund-detail .fd-card { background:var(--surface); border-radius:24px; padding:18px; margin-bottom:16px; min-width:0; box-shadow:var(--depth),inset 0 0 0 1px var(--hair) }
.fund-detail .fd-section-head { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:13px }
.fund-detail .fd-section-head h2 { font-size:20px; font-weight:650; letter-spacing:-.038em; line-height:1.2; color:var(--ink) }
.fund-detail .fd-goal .fd-section-head h2 { font-size:17px; font-weight:600 }
.fund-detail .fd-percent { color:var(--sub); font-size:14px; white-space:nowrap }
.fund-detail .fd-goal-numbers { display:flex; align-items:baseline; flex-wrap:wrap; gap:5px 8px; margin:0 0 13px; font-size:14px; color:var(--sub) }
.fund-detail .fd-goal-numbers b { font-size:24px; font-weight:600; line-height:1.25; color:var(--ink); letter-spacing:-.04em; overflow-wrap:anywhere }
.fund-detail .fd-goal-numbers > span { overflow-wrap:anywhere; min-width:0 }
.fund-detail .fd-goal-numbers:last-child { margin-bottom:0 }
.fund-detail .fd-progress { height:8px; border-radius:10px; overflow:hidden; background:var(--wash) }
.fund-detail .fd-progress > span { height:100%; display:block; background:var(--accent); border-radius:inherit }
.fund-detail .fd-progress.budget > span { background:var(--positive) }
.fund-detail .fd-chart { margin:23px 0 18px }
.fund-detail .fd-chart > .fd-section-head { margin:0 2px 12px }
.fund-detail .fd-period { position:relative; display:flex; align-items:center; gap:4px; color:var(--sub); font-size:14px; flex:none }
.fund-detail .fd-period select { appearance:none; -webkit-appearance:none; padding:10px 19px 10px 0; max-width:142px; width:100%; cursor:pointer }
.fund-detail .fd-period > div { pointer-events:none; position:absolute; right:0 }
.fund-detail .fd-chart-reading { display:flex; flex-direction:column; gap:4px; min-height:57px }
.fund-detail .fd-chart-reading b { font-size:25px; line-height:1.2; font-weight:610; letter-spacing:-.045em; overflow-wrap:anywhere }
.fund-detail .fd-chart-reading > span { color:var(--sub); font-size:14px }
.fund-detail .fd-chart-svg { display:block; width:100%; overflow:visible; margin:3px 0 -7px; touch-action:pan-y; cursor:crosshair }
.fund-detail .fd-chart-dates { display:flex; flex-wrap:wrap; justify-content:space-between; gap:10px; color:var(--sub); font-size:14px }
.fund-detail .fd-chart-range { display:block; width:100%; height:24px; margin-top:10px; accent-color:var(--accent); cursor:pointer }
.fund-detail .fd-chart-operation { display:flex; align-items:baseline; gap:8px; font-size:14px; border-top:1px solid var(--line); margin-top:10px; padding-top:12px; min-width:0 }
.fund-detail .fd-chart-operation > span:first-child { font-weight:600; flex-shrink:0; max-width:55%; overflow-wrap:anywhere }
.fund-detail .fd-chart-operation > span + span { color:var(--sub); overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.fund-detail .fd-chart-empty { text-align:center; color:var(--sub); font-size:14px; line-height:1.5; padding:5px 0 }
.fund-detail .fd-chart-empty svg { display:block; width:100%; opacity:.55; margin:0 auto 15px }
.fund-detail .fd-chart-empty p { max-width:260px; margin:0 auto }
.fund-detail .fd-details { padding:0 18px }
.fund-detail .fd-details > summary { display:flex; align-items:center; justify-content:space-between; gap:10px; min-height:55px; font-size:15px; font-weight:550; color:var(--accent); list-style:none }
.fund-detail .fd-details[open] > summary { border-bottom:1px solid var(--line) }
.fund-detail .fd-detail-body { padding:9px 0 18px }
.fund-detail .fd-data-row { display:flex; justify-content:space-between; align-items:baseline; flex-wrap:wrap; gap:6px 10px; font-size:14px; padding:9px 0; color:var(--sub) }
.fund-detail .fd-data-row b { color:var(--ink); font-weight:550 }
.fund-detail .fd-goal-basis { margin:10px 0 0; color:var(--sub); font-size:14px; line-height:1.5 }
.fund-detail .fd-unresolved .fd-goal-basis { padding-bottom:16px }
.fund-detail .fd-plan { border-radius:15px; background:var(--soft); color:var(--accent); padding:14px; margin:10px 0 12px }
.fund-detail .fd-plan h3 { font-size:14px; font-weight:600; margin-bottom:5px }
.fund-detail .fd-plan p { font-size:14px; line-height:1.5 }
.fund-detail .fd-totals { display:grid; grid-template-columns:1fr 1fr; gap:18px 12px; margin-top:19px; padding-top:17px; border-top:1px solid var(--line) }
.fund-detail .fd-totals > div { min-width:0; display:flex; flex-direction:column; gap:5px }
.fund-detail .fd-totals span { color:var(--sub); font-size:14px }
.fund-detail .fd-totals b { font-size:17px; font-weight:550; letter-spacing:-.035em; overflow-wrap:anywhere }
.fund-detail .fd-budget,.fund-detail .fd-sources { margin-top:22px }
.fund-detail .fd-budget h2,.fund-detail .fd-sources h2 { font-size:16px }
.fund-detail .fd-source { display:flex; align-items:center; gap:9px; padding:12px 0; border-top:1px solid var(--line); min-width:0 }
.fund-detail .fd-source-avatar { width:34px; height:34px; border-radius:50%; display:grid; place-items:center; flex:none; color:var(--accent); background:var(--soft) }
.fund-detail .fd-source-avatar.tone-1 { color:var(--positive); background:color-mix(in srgb,var(--positive) 10%,var(--surface)) }
.fund-detail .fd-source-avatar.tone-2 { color:var(--sub); background:var(--wash) }
.fund-detail .fd-source-name { font-size:14px; line-height:1.4; flex:1; min-width:0; overflow-wrap:anywhere }
.fund-detail .fd-source-money { display:flex; flex-direction:column; align-items:flex-end; gap:3px; max-width:51%; font-size:14px; font-weight:550; overflow-wrap:anywhere }
.fund-detail .fd-source-money span { max-width:100% }
.fund-detail .fd-history { margin:26px 0 18px }
.fund-detail .fd-count { font-size:14px; color:var(--sub); min-width:25px; min-height:25px; border-radius:50%; display:grid; place-items:center; padding:3px 6px }
.fund-detail .fd-day { margin-top:17px }
.fund-detail .fd-day > h3 { font-size:17px; font-weight:610; margin:0 2px 9px }
.fund-detail .fd-entry-list { border-radius:24px; overflow:hidden; background:var(--surface); box-shadow:var(--depth),inset 0 0 0 1px var(--hair) }
.fund-detail .fd-entry { position:relative; display:flex; align-items:center; text-align:left; width:100%; min-width:0; gap:11px; min-height:77px; padding:14px }
.fund-detail .fd-entry + .fd-entry::before { content:''; position:absolute; top:0; left:67px; right:14px; height:1px; background:var(--line) }
.fund-detail .fd-entry-icon { width:42px; height:42px; border-radius:15px; flex:none; display:grid; place-items:center; background:var(--soft); color:var(--accent) }
.fund-detail .fd-entry-icon.deposit { color:var(--positive); background:color-mix(in srgb,var(--positive) 12%,var(--surface)) }
.fund-detail .fd-entry-copy { display:flex; flex-direction:column; gap:4px; flex:1; min-width:0 }
.fund-detail .fd-entry-copy b { font-size:16px; font-weight:570; line-height:1.3; overflow-wrap:anywhere }
.fund-detail .fd-entry-copy > span { color:var(--sub); font-size:14px; line-height:1.4; overflow-wrap:anywhere }
.fund-detail .fd-entry-amount { max-width:47%; font-size:17px; font-weight:610; letter-spacing:-.035em; text-align:right; overflow-wrap:anywhere }
.fund-detail .fd-history-empty { text-align:center; display:flex; align-items:center; flex-direction:column; gap:11px; padding:28px 20px; color:var(--sub); font-size:14px; line-height:1.5 }
.fund-detail .fd-history-empty p { max-width:270px }
.fund-detail .fd-empty { color:var(--sub); text-align:center; padding:80px 0; font-size:15px }
@media(max-width:350px) {
  .fund-detail .fd-card { padding:16px }
  .fund-detail .fd-details { padding:0 16px }
  .fund-detail .fd-chart > .fd-section-head { align-items:flex-start }
  .fund-detail .fd-chart > .fd-section-head h2 { font-size:18px }
  .fund-detail .fd-entry { gap:8px; padding:13px 11px }
  .fund-detail .fd-entry-icon { width:36px; height:38px; border-radius:13px }
  .fund-detail .fd-entry-amount { font-size:16px; max-width:44% }
  .fund-detail .fd-entry + .fd-entry::before { left:55px; right:11px }
}
`;
