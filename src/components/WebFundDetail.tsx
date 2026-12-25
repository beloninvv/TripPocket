import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { FundEntryRow, FundRow } from '../db/types';
import { formatAmount } from '../lib/currencies';
import { personalShare } from '../lib/fund';
import { formatDayLabel } from '../lib/date';
import type { FundStats } from '../services/analytics';

export function WebFundDetail({ fund, entries, stats, loading }: {
  fund: FundRow | null;
  entries: FundEntryRow[];
  stats: FundStats | null;
  loading: boolean;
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
  const add = (type: 'deposit' | 'expense') => {
    if (fund) router.push({ pathname: '/fund/entry', params: { fundId: fund.id, type } });
  };

  return <section className="tp-page fund-detail" aria-label={fund?.name ?? t('funds.title')}>
    <style>{styles}</style>
    <div className="tp-content">
      <header className="fd-nav">
        <button type="button" className="fd-back" aria-label={t('funds.title')} onClick={() => router.back()}>
          <Ionicons name="chevron-back" size={19} color="currentColor" />
          {t('funds.title')}
        </button>
        <button type="button" className="fd-close" aria-label={t('common.close')} onClick={() => router.back()}>
          <Ionicons name="close" size={20} color="currentColor" />
        </button>
      </header>
      {!fund || !stats ? <div className="fd-empty" role="status">{t(loading ? 'common.loading' : 'common.empty')}</div> : <>
        <div className="fd-title-row">
          <span className="fd-mark" aria-hidden="true"><Ionicons name="leaf-outline" size={25} color="currentColor" /></span>
          <span className="fd-currency">{fund.currency}</span>
        </div>
        <h1 className="fd-title">{fund.name}</h1>

        <section className="fd-hero" aria-label={t('funds.balance')}>
          <span className="fd-eyebrow">{t('funds.balance')}</span>
          <div className={`fd-balance${stats.balance < 0 ? ' negative' : ''}`}>{money(stats.balance)}</div>
          <div className="fd-actions">
            <button type="button" onClick={() => add('deposit')}>
              <Ionicons name="add" size={20} color="currentColor" /><span>{t('funds.deposit')}</span>
            </button>
            <button type="button" onClick={() => add('expense')}>
              <Ionicons name="remove" size={20} color="currentColor" /><span>{t('funds.spend')}</span>
            </button>
          </div>
          <div className="fd-totals">
            <div><span><i className="fd-dot" />{t('funds.contributions')}</span><b>{money(stats.deposited)}</b></div>
            <div><span><i className="fd-dot out" />{t('funds.spent')}</span><b>{money(stats.spent)}</b></div>
            {stats.returned > 0 && <div><span>{t('fundReport.returned')}</span><b>{money(stats.returned)}</b></div>}
            {stats.spent > 0 && <div><span>{t('payment.totals')}</span><b>{stats.unresolvedCount ? '—' : money(stats.personalSpent)}</b></div>}
          </div>
        </section>

        <BalanceHistory key={fund.id} entries={entries} currency={fund.currency} createdAt={fund.created_at} />

        {fund.goal == null && <section className="fd-goal fd-card">
          <div className="fd-section-head"><h2>{t('fundReport.personalProgress')}</h2></div>
          <div className="fd-goal-numbers"><b>{money(stats.own)}</b></div>
          <p className="fd-goal-basis">{t('fundReport.goalBasis')}</p>
        </section>}

        {fund.goal != null && <section className="fd-goal fd-card">
          <div className="fd-section-head"><h2>{t('funds.myGoal')}</h2>
            <span className="fd-percent">{Math.round(progress * 100)}%</span>
          </div>
          <div className="fd-goal-numbers"><b>{money(stats.own)}</b><span>/ {money(fund.goal)}</span></div>
          <div className="fd-progress" role="progressbar" aria-label={t('funds.myGoal')}
            aria-valuenow={progress * 100} aria-valuemin={0} aria-valuemax={100}
            aria-valuetext={`${money(stats.own)} / ${money(fund.goal)}`}>
            <span style={{ width: `${progress * 100}%` }} />
          </div>
          <p className="fd-goal-basis">{t('fundReport.goalBasis')}</p>
          {stats.goalLeft === 0 ? <p className="fd-achieved"><Ionicons name="checkmark-circle-outline" size={18} color="currentColor" />{t('funds.goalDone')}</p> :
            <div className="fd-goal-left"><span>{t('funds.goalRemaining')}</span><b>{money(stats.goalLeft ?? 0)}</b></div>}
          {fund.target_date != null && <div className="fd-target"><Ionicons name="calendar-outline" size={15} color="currentColor" />
            {t('funds.targetDate')}<span>{date(fund.target_date)}</span>
          </div>}
          {stats.monthlyNeeded != null && stats.daysLeft != null && <div className="fd-plan">
            <span className="fd-plan-icon" aria-hidden="true"><Ionicons name="trending-up" size={23} color="currentColor" /></span>
            <div><h3>{t('funds.monthlyPlan')}</h3>
              <p>{t('funds.monthlyNeeded', { amount: money(Math.ceil(stats.monthlyNeeded)), days: stats.daysLeft })}</p>
            </div>
          </div>}
        </section>}

        {fund.budget != null && <section className="fd-card fd-budget">
          <div className="fd-section-head"><h2>{t('funds.collected')}</h2><Ionicons name="layers-outline" size={18} color="currentColor" /></div>
          <div className="fd-goal-numbers"><b>{money(stats.deposited)}</b><span>/ {money(fund.budget)}</span></div>
          <div className="fd-progress budget" role="progressbar" aria-label={t('funds.collected')}
            aria-valuenow={fund.budget > 0 ? Math.max(0, Math.min(100, stats.deposited / fund.budget * 100)) : 0}
            aria-valuemin={0} aria-valuemax={100} aria-valuetext={`${money(stats.deposited)} / ${money(fund.budget)}`}>
            <span style={{ width: `${fund.budget > 0 ? Math.max(0, Math.min(100, stats.deposited / fund.budget * 100)) : 0}%` }} />
          </div>
          <p className="fd-goal-basis">{t('funds.spentOfBudget', { amount: money(stats.spent) })}</p>
        </section>}

        {stats.bySource.length > 0 && <section className="fd-card fd-sources">
          <div className="fd-section-head"><h2>{t('funds.bySource')}</h2><Ionicons name="people-outline" size={19} color="currentColor" /></div>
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

        {stats.unresolvedCount > 0 && <section className="fd-card" role="status">
          <div className="fd-section-head"><h2>{t('fundReport.unresolvedTitle')}</h2><span className="fd-count">{stats.unresolvedCount}</span></div>
          <p className="fd-goal-basis">{t('fundReport.unresolvedHint')}</p>
        </section>}
        <section className="fd-history" aria-label={t('funds.history')}>
          <div className="fd-section-head"><h2>{t('funds.history')}</h2><span className="fd-count">{entries.length}</span></div>
          {entries.length === 0 ? <div className="fd-history-empty">
            <Ionicons name="receipt-outline" size={26} color="currentColor" /><p>{t('funds.noEntries')}</p>
          </div> : <div className="fd-entry-list">{entries.map(entry => {
            const deposit = entry.type === 'deposit';
            const returned = entry.is_return === 1;
            const share = !deposit && !returned ? personalShare(entry) : null;
            return <button type="button" className="fd-entry" key={entry.id}
              onClick={() => router.push({ pathname: '/fund/entry', params: { fundId: fund.id, entryId: entry.id } })}>
              <span className={`fd-entry-icon${deposit ? ' deposit' : ''}`} aria-hidden="true">
                <Ionicons name={deposit ? 'arrow-down' : 'arrow-up'} size={18} color="currentColor" />
              </span>
              <span className="fd-entry-copy"><b>{entry.note || t(deposit ? 'funds.deposit' : returned ? 'fundReport.returned' : 'funds.spend')}</b>
                <span>{formatDayLabel(entry.spent_at, i18n.language, t('common.today'))} · {returned ? t('fundReport.returned') : source(entry.source)}</span>
                {!deposit && !returned && <span>{share == null ? t('fundReport.indicateShare') : t('fundReport.personalShare', { amount: money(share) })}</span>}
              </span>
              <span className={`fd-entry-amount${deposit ? ' positive' : ''}`}>{deposit ? '+' : '−'}{money(entry.amount)}</span>
            </button>;
          })}</div>}
        </section>

        <button type="button" className="fd-settings" onClick={() => router.push({ pathname: '/fund/edit', params: { id: fund.id } })}>
          <Ionicons name="options-outline" size={18} color="currentColor" /><span>{t('funds.editFund')}</span>
          <Ionicons name="chevron-forward" size={16} color="currentColor" />
        </button>
      </>}
    </div>
  </section>;
}

function BalanceHistory({ entries, currency, createdAt }: {
  entries: FundEntryRow[];
  currency: string;
  createdAt: number;
}) {
  const { t, i18n } = useTranslation();
  const gradient = useId().replace(/:/g, '');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const points = useMemo(() => {
    let balance = 0;
    return [...entries].sort((a, b) => a.spent_at - b.spent_at || a.created_at - b.created_at || a.id.localeCompare(b.id))
      .map(entry => {
        balance += entry.type === 'deposit' ? entry.amount : -entry.amount;
        return { entry, balance };
      });
  }, [entries]);
  const selectedIndex = selectedId ? points.findIndex(point => point.entry.id === selectedId) : -1;
  const index = selectedIndex >= 0 ? selectedIndex : points.length - 1;
  const selected = points[index];
  const money = (value: number) => formatAmount(value, currency);
  const date = (timestamp: number) => new Date(timestamp).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' });
  const start = Math.min(createdAt, points[0]?.entry.spent_at ?? createdAt);
  const end = Math.max(Date.now(), points[points.length - 1]?.entry.spent_at ?? start);
  const { high, low } = points.reduce((range, point) => ({
    high: Math.max(range.high, point.balance), low: Math.min(range.low, point.balance),
  }), { high: 0, low: 0 });
  const spread = high - low || 1;
  const x = (timestamp: number) => 12 + (timestamp - start) / Math.max(1, end - start) * 416;
  const y = (balance: number) => 150 - (balance - low) / spread * 118;
  // Each jump is an actual operation; flat segments show the unchanged balance between operations.
  let line = `M12 ${y(0)}`;
  for (const point of points) line += ` H${x(point.entry.spent_at)} V${y(point.balance)}`;
  if (selected) line += ` H428`;
  const area = `${line} V166 H12 Z`;

  return <section className="fd-chart fd-card" aria-label={t('funds.balanceHistory')}>
    <div className="fd-section-head"><h2>{t('funds.balanceHistory')}</h2><span className="fd-period">{t('funds.allTime')}</span></div>
    {!selected ? <div className="fd-chart-empty"><svg viewBox="0 0 320 100" fill="none" aria-hidden="true">
      <path d="M0 83H320M0 45H320" stroke="var(--line)" strokeDasharray="3 6" />
      <path d="M16 82h68V67h63V44h72V22h85" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="304" cy="22" r="5" fill="var(--accent)" />
    </svg><p>{t('funds.chartEmpty')}</p></div> : <>
      <div className="fd-chart-reading" aria-live="polite"><b>{money(selected.balance)}</b>
        <span>{t('funds.balanceAt', { date: date(selected.entry.spent_at) })}</span>
      </div>
      <svg className="fd-chart-svg" viewBox="0 0 440 180" role="img"
        aria-label={`${t('funds.balanceHistory')}: ${money(points[points.length - 1].balance)}`}>
        <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity=".23" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity=".015" />
        </linearGradient></defs>
        {[32, 91, 150].map(value => <line key={value} x1="12" y1={value} x2="428" y2={value} stroke="var(--line)" strokeDasharray="3 6" />)}
        <path d={area} fill={`url(#${gradient})`} />
        {low < 0 && <line x1="12" y1={y(0)} x2="428" y2={y(0)} stroke="var(--sub)" strokeDasharray="3 4" opacity=".55" />}
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth="2.3" strokeLinejoin="round" />
        <line x1={x(selected.entry.spent_at)} y1="23" x2={x(selected.entry.spent_at)} y2="166" stroke="var(--accent)" strokeDasharray="3 4" opacity=".35" />
        <circle cx={x(selected.entry.spent_at)} cy={y(selected.balance)} r="7" fill="var(--paper)" stroke="var(--accent)" strokeWidth="2.5" />
      </svg>
      <div className="fd-chart-dates"><span>{date(start)}</span><span>{date(end)}</span></div>
      {points.length > 1 && <input className="fd-chart-range" type="range" min={0} max={points.length - 1} value={index} step={1}
        aria-label={t('funds.selectOperation')} aria-valuetext={`${date(selected.entry.spent_at)}: ${money(selected.balance)}`}
        onChange={event => setSelectedId(points[Number(event.target.value)].entry.id)} />}
      <div className="fd-chart-operation"><span className={selected.entry.type === 'deposit' ? 'positive' : ''}>
        {selected.entry.type === 'deposit' ? '+' : '−'}{money(selected.entry.amount)}
      </span><span>{selected.entry.note || t(selected.entry.type === 'deposit' ? 'funds.deposit' : selected.entry.is_return === 1 ? 'fundReport.returned' : 'funds.spend')}</span></div>
    </>}
  </section>;
}

const styles = `
.fund-detail .fd-nav { min-height:66px; display:flex; align-items:center; justify-content:space-between; gap:12px }
.fund-detail .fd-back { color:var(--accent); display:flex; align-items:center; gap:3px; font-size:14px; min-height:44px; margin-left:-5px }
.fund-detail .fd-close { width:38px; height:38px; border-radius:50%; display:grid; place-items:center; color:var(--sub); background:var(--wash) }
.fund-detail .fd-title-row { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:10px }
.fund-detail .fd-mark { width:48px; height:48px; display:grid; place-items:center; border-radius:17px; color:var(--accent); background:var(--soft) }
.fund-detail .fd-currency { font-size:11px; letter-spacing:.1em; color:var(--sub); border:1px solid var(--line); border-radius:20px; padding:6px 11px }
.fund-detail .fd-title { font-size:clamp(26px,7vw,34px); font-weight:550; letter-spacing:-.05em; line-height:1.15; margin:15px 0 24px; overflow-wrap:anywhere }
.fund-detail .fd-hero { margin-bottom:22px }
.fund-detail .fd-eyebrow { color:var(--sub); font-size:13px }
.fund-detail .fd-balance { font-size:clamp(34px,9vw,46px); line-height:1.2; letter-spacing:-.065em; font-weight:500; margin:7px 0 23px; overflow-wrap:anywhere }
.fund-detail .negative { color:var(--negative) }
.fund-detail .positive { color:var(--positive) }
.fund-detail .fd-actions { display:grid; grid-template-columns:1fr 1fr; gap:10px }
.fund-detail .fd-actions button { min-height:48px; border-radius:28px; display:flex; justify-content:center; align-items:center; gap:7px; font-size:14px; font-weight:550; color:var(--on-accent); background:var(--accent); padding:10px }
.fund-detail .fd-actions button + button { color:var(--accent); background:var(--soft) }
.fund-detail .fd-totals { display:grid; grid-template-columns:1fr 1fr; gap:16px; margin-top:22px; padding:18px 0 0; border-top:1px solid var(--line) }
.fund-detail .fd-totals > div { min-width:0; display:flex; flex-direction:column; gap:6px }
.fund-detail .fd-totals span { display:flex; align-items:center; gap:6px; color:var(--sub); font-size:11px }
.fund-detail .fd-totals b { font-size:16px; font-weight:500; letter-spacing:-.035em; overflow-wrap:anywhere }
.fund-detail .fd-dot { width:5px; height:5px; background:var(--positive); border-radius:50%; flex:none }
.fund-detail .fd-dot.out { background:var(--sub) }
.fund-detail .fd-card { border:1px solid var(--line); background:var(--surface); border-radius:22px; padding:20px; margin-bottom:16px; min-width:0 }
.fund-detail .fd-section-head { display:flex; align-items:center; justify-content:space-between; gap:10px; color:var(--sub); margin-bottom:17px }
.fund-detail .fd-section-head h2 { font-size:16px; font-weight:550; letter-spacing:-.035em; line-height:1.3; color:var(--ink) }
.fund-detail .fd-period { color:var(--sub); font-size:10px; white-space:nowrap; padding:5px 8px; border:1px solid var(--line); border-radius:14px }
.fund-detail .fd-chart-reading { display:flex; flex-direction:column; gap:5px; min-height:57px }
.fund-detail .fd-chart-reading b { font-size:25px; line-height:1.2; font-weight:500; letter-spacing:-.05em; overflow-wrap:anywhere }
.fund-detail .fd-chart-reading > span { color:var(--sub); font-size:11px }
.fund-detail .fd-chart-svg { display:block; width:100%; overflow:visible; margin:3px 0 -7px }
.fund-detail .fd-chart-dates { display:flex; justify-content:space-between; gap:10px; color:var(--sub); font-size:10px }
.fund-detail .fd-chart-range { display:block; width:100%; height:24px; margin-top:10px; accent-color:var(--accent); cursor:pointer }
.fund-detail .fd-chart-operation { display:flex; align-items:baseline; gap:8px; font-size:11px; border-top:1px solid var(--line); margin-top:12px; padding-top:12px; min-width:0 }
.fund-detail .fd-chart-operation > span:first-child { font-weight:550; flex-shrink:0; max-width:55%; overflow-wrap:anywhere }
.fund-detail .fd-chart-operation > span + span { color:var(--sub); overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.fund-detail .fd-chart-empty { text-align:center; color:var(--sub); font-size:12px; line-height:1.6; padding:12px 0 5px }
.fund-detail .fd-chart-empty svg { display:block; width:100%; opacity:.55; margin:0 auto 15px }
.fund-detail .fd-chart-empty p { max-width:260px; margin:0 auto }
.fund-detail .fd-percent { padding:5px 9px; border-radius:16px; background:var(--soft); color:var(--accent); font-size:12px; font-weight:500 }
.fund-detail .fd-goal-numbers { display:flex; align-items:baseline; flex-wrap:wrap; gap:5px 8px; margin:0 0 14px; font-size:12px; color:var(--sub) }
.fund-detail .fd-goal-numbers b { font-size:23px; font-weight:500; line-height:1.25; color:var(--ink); letter-spacing:-.05em; overflow-wrap:anywhere }
.fund-detail .fd-goal-numbers > span { overflow-wrap:anywhere; min-width:0 }
.fund-detail .fd-progress { height:6px; border-radius:10px; overflow:hidden; background:var(--wash) }
.fund-detail .fd-progress > span { height:100%; display:block; background:var(--accent); border-radius:inherit }
.fund-detail .fd-progress.budget > span { background:var(--positive) }
.fund-detail .fd-goal-basis { margin-top:9px; color:var(--sub); font-size:11px; line-height:1.5 }
.fund-detail .fd-goal-left { display:flex; justify-content:space-between; flex-wrap:wrap; gap:5px 10px; color:var(--sub); font-size:12px; margin-top:19px }
.fund-detail .fd-goal-left b { font-weight:500; color:var(--ink) }
.fund-detail .fd-achieved { display:flex; gap:6px; align-items:center; font-size:13px; color:var(--positive); margin-top:17px }
.fund-detail .fd-target { display:flex; flex-wrap:wrap; align-items:center; gap:6px; color:var(--sub); font-size:11px; margin-top:14px }
.fund-detail .fd-target > span { margin-left:auto; color:var(--ink) }
.fund-detail .fd-plan { border-radius:15px; background:var(--soft); color:var(--accent); padding:14px; margin:19px -5px -5px; display:flex; gap:10px; align-items:flex-start }
.fund-detail .fd-plan-icon { flex:none; margin-top:2px }
.fund-detail .fd-plan h3 { font-size:12px; font-weight:550; margin-bottom:5px }
.fund-detail .fd-plan p { font-size:12px; line-height:1.65 }
.fund-detail .fd-source { display:flex; align-items:center; gap:9px; padding:12px 0; border-top:1px solid var(--line); min-width:0 }
.fund-detail .fd-source-avatar { width:34px; height:34px; border-radius:50%; display:grid; place-items:center; flex:none; color:var(--accent); background:var(--soft) }
.fund-detail .fd-source-avatar.tone-1 { color:var(--positive); background:color-mix(in srgb,var(--positive) 10%,var(--surface)) }
.fund-detail .fd-source-avatar.tone-2 { color:var(--sub); background:var(--wash) }
.fund-detail .fd-source-name { font-size:12px; line-height:1.4; flex:1; min-width:0; overflow-wrap:anywhere }
.fund-detail .fd-source-money { display:flex; flex-direction:column; align-items:flex-end; gap:3px; max-width:51%; font-size:12px; font-weight:500; overflow-wrap:anywhere }
.fund-detail .fd-source-money span { max-width:100% }
.fund-detail .fd-history { margin:27px 0 18px }
.fund-detail .fd-count { font-size:11px; color:var(--sub); background:var(--wash); min-width:25px; min-height:25px; border-radius:50%; display:grid; place-items:center; padding:3px 6px }
.fund-detail .fd-history .fd-section-head { margin-bottom:8px }
.fund-detail .fd-entry-list { border-top:1px solid var(--line) }
.fund-detail .fd-entry { display:flex; align-items:center; text-align:left; width:100%; min-width:0; gap:10px; padding:16px 0; border-bottom:1px solid var(--line) }
.fund-detail .fd-entry-icon { width:35px; height:35px; border-radius:50%; flex:none; display:grid; place-items:center; background:var(--wash); color:var(--sub) }
.fund-detail .fd-entry-icon.deposit { color:var(--positive); background:color-mix(in srgb,var(--positive) 10%,var(--paper)) }
.fund-detail .fd-entry-copy { display:flex; flex-direction:column; gap:5px; flex:1; min-width:0 }
.fund-detail .fd-entry-copy b { font-size:13px; font-weight:500; line-height:1.35; overflow-wrap:anywhere }
.fund-detail .fd-entry-copy > span { color:var(--sub); font-size:10px; line-height:1.5; overflow-wrap:anywhere }
.fund-detail .fd-entry-amount { max-width:47%; font-size:14px; font-weight:500; letter-spacing:-.035em; text-align:right; overflow-wrap:anywhere }
.fund-detail .fd-history-empty { text-align:center; display:flex; align-items:center; flex-direction:column; gap:11px; padding:28px 20px; color:var(--sub); font-size:13px; line-height:1.6 }
.fund-detail .fd-history-empty p { max-width:270px }
.fund-detail .fd-settings { display:flex; width:100%; align-items:center; gap:9px; min-height:52px; border-radius:17px; padding:13px 15px; background:var(--wash); color:var(--sub); text-align:left; font-size:13px }
.fund-detail .fd-settings > span { flex:1 }
.fund-detail .fd-empty { color:var(--sub); text-align:center; padding:80px 0; font-size:14px }
@media(max-width:350px) {
  .fund-detail .fd-card { padding:16px }
  .fund-detail .fd-section-head h2 { font-size:15px }
  .fund-detail .fd-entry { gap:8px }
  .fund-detail .fd-entry-icon { width:29px; height:29px }
  .fund-detail .fd-entry-amount { font-size:12px; max-width:44% }
  .fund-detail .fd-totals b { font-size:14px }
  .fund-detail .fd-plan { padding:12px; gap:8px }
}
`;
