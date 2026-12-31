import { ProfileButton } from './WalletUI';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import type { FundEntryRow, FundRow } from '../db/types';
import { formatAmount } from '../lib/currencies';
import { computeFundStats } from '../services/analytics';
import { useTheme } from '../theme/ThemeProvider';
import { HowItWorks } from './HowItWorks';

export function WebFunds({ funds, entries, loading }: {
  funds: FundRow[];
  entries: FundEntryRow[];
  loading: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { colors, isDark } = useTheme();
  const router = useRouter();
  const [showArchive, setShowArchive] = useState(false);
  const [initialLoad, setInitialLoad] = useState(loading);
  useEffect(() => {
    if (!loading) setInitialLoad(false);
  }, [loading]);
  const archiveCount = funds.filter(fund => fund.is_archived).length;
  const archived = showArchive && archiveCount > 0;
  useEffect(() => {
    if (!archiveCount) setShowArchive(false);
  }, [archiveCount]);
  const items = useMemo(() => {
    const byFund = new Map<string, FundEntryRow[]>();
    for (const entry of entries) {
      const rows = byFund.get(entry.fund_id) ?? [];
      rows.push(entry);
      byFund.set(entry.fund_id, rows);
    }
    return funds.filter(fund => !!fund.is_archived === archived).map((fund) => ({
      fund,
      stats: computeFundStats(fund, byFund.get(fund.id) ?? []),
    }));
  }, [funds, entries, archived]);
  const tones = [colors.primary, colors.success, isDark ? '#E5B68F' : '#9A6033'];
  const date = (timestamp: number) => new Date(timestamp).toLocaleDateString(
    i18n.language === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric' }
  );
  const create = () => {
    setShowArchive(false);
    router.push('/fund/edit');
  };

  return (
    <section className="tp-page tp-funds" aria-label={t('funds.title')} aria-busy={loading}>
      <style>{styles}</style>
      <div className="tp-content">
        <header className="tp-head">
          <h1>{t('funds.title')}</h1>
          <div className="tp-head-actions">
            {funds.length > 0 && <button type="button" className="fund-create" aria-label={t('funds.new')} onClick={create}>
              <Ionicons name="add" size={21} color={colors.primary} />
              <span>{t('funds.new')}</span>
            </button>}
            <ProfileButton />
          </div>
        </header>
        {/* Keep the same guide mounted across refreshes, even if the first fund arrives. */}
        {initialLoad && !funds.length ? <div className="fund-loading" role="status">{t('common.loading')}</div> : (
          <div className={funds.length ? 'fund-guide' : 'fund-empty'}>
            {!funds.length && <>
              <FundGarden />
              <h2>{t('guide.fundEmpty')}</h2>
              <p>{t('guide.fundEmptyHint')}</p>
              <button type="button" className="fund-empty-create" aria-label={t('funds.new')} onClick={create}>
                <Ionicons name="add" size={20} color={colors.onPrimary} />{t('funds.new')}
              </button>
            </>}
            <HowItWorks topic="fund" />
          </div>
        )}
        {archiveCount > 0 && <div className="fund-switch" role="group" aria-label={t('funds.title')}>
          <button type="button" aria-pressed={!archived} onClick={() => setShowArchive(false)}>{t('funds.active')}</button>
          <button type="button" aria-pressed={archived} onClick={() => setShowArchive(true)}>
            {t('funds.archive')} · {archiveCount}
          </button>
        </div>}
        {!!funds.length && (
          items.length ? (
            <>
              {archived && <p className="fund-intro">{t('funds.archiveHint')}</p>}
              <div className="fund-list">
                {items.map(({ fund, stats }, index) => {
                  const tone = tones[index % tones.length];
                  const hasGoal = fund.goal != null;
                  const progress = fund.goal != null && fund.goal > 0
                    ? Math.max(0, Math.min(1, stats.own / fund.goal)) : 0;
                  const done = hasGoal && stats.goalLeft === 0;
                  return (
                    <button type="button" className="fund-card" key={fund.id}
                      style={{ '--fund-tone': tone } as CSSProperties}
                      onClick={() => router.push(`/fund/${fund.id}`)}
                      aria-label={`${t('funds.openFund')} · ${fund.name}`}>
                      <div className="fund-card-head">
                        <span className="fund-mark" aria-hidden="true"><FundMark variant={index % 3} /></span>
                        <span className="fund-currency">{fund.currency}</span>
                        <Ionicons name="arrow-forward" size={20} color={colors.textMuted} />
                      </div>
                      <h2>{fund.name}</h2>
                      <div className="fund-balance-label">{t('funds.balance')}</div>
                      <div className={`fund-balance${stats.balance < 0 ? ' negative' : ''}`}>
                        {formatAmount(stats.balance, fund.currency)}
                      </div>

                      {hasGoal ? <div className="fund-goal">
                        <div className="fund-goal-title">
                          <span>{t('funds.myGoal')}</span>
                          {done && <span className="fund-done"><Ionicons name="checkmark" size={14} color={tone} />{t('funds.goalDone')}</span>}
                        </div>
                        <div className="fund-progress" role="progressbar" aria-label={t('funds.myGoal')}
                          aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress * 100}
                          aria-valuetext={`${formatAmount(stats.own, fund.currency)} / ${formatAmount(fund.goal!, fund.currency)}`}>
                          <span style={{ width: `${progress * 100}%` }} />
                        </div>
                        <div className="fund-goal-numbers">
                          <b>{formatAmount(stats.own, fund.currency)}</b>
                          <span>/ {formatAmount(fund.goal!, fund.currency)}</span>
                        </div>
                      </div> : <div className="fund-goal-numbers"><span>{t('fundReport.personalProgress')}</span><b>{formatAmount(stats.own, fund.currency)}</b></div>}

                      <div className="fund-movement">
                        <span>{t('funds.contributions')}<b>{formatAmount(stats.deposited, fund.currency)}</b></span>
                        <span>{t('funds.spent')}<b>{formatAmount(stats.spent, fund.currency)}</b></span>
                        {stats.returned > 0 && <span>{t('fundReport.returned')}<b>{formatAmount(stats.returned, fund.currency)}</b></span>}
                        {stats.unresolvedCount > 0 && <span>{t('fundReport.unresolvedTitle')}<b>{stats.unresolvedCount}</b></span>}
                        {fund.target_date != null && <span className="fund-target">{t('funds.targetBy')}<b>{date(fund.target_date)}</b></span>}
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          ) : <p className="fund-intro">{t('funds.noActive')}</p>
        )}
      </div>
    </section>
  );
}

function FundMark({ variant }: { variant: number }) {
  return (
    <svg viewBox="0 0 42 42" fill="none" width="42" height="42">
      {variant === 0 ? <>
        <path d="M21 33V14M21 25C10 25 8 19 9 14c8-1 12 3 12 11ZM21 20c0-9 5-13 12-12 1 7-3 12-12 12Z" />
        <path d="M12 34h18" />
      </> : variant === 1 ? <>
        <path d="m21 7 4 9 10 1-7.5 7 2 10L21 29l-8.5 5 2-10L7 17l10-1 4-9Z" />
        <path d="m18 20 2.5 2.5 5-5" />
      </> : <>
        <path d="M8 32V15h26v17H8ZM13 15V9h16v6M8 20h26M16 20v12m10-12v12" />
        <path d="M18 9c-1-5 5-7 6-2l-3 2" />
      </>}
    </svg>
  );
}

function FundGarden() {
  return (
    <svg className="fund-garden" aria-hidden="true" viewBox="0 0 320 256" fill="none">
      <path d="M69 223V106c0-51 40-87 91-87s91 36 91 87v117" className="fund-garden-arch" />
      <path d="M89 219V108c0-42 30-70 71-70s71 28 71 70v111" className="fund-garden-inset" />
      <path d="M160 38v100M89 115h142" className="fund-garden-fine" />
      <circle cx="193" cy="79" r="17" className="fund-garden-sun" />
      <path d="M95 172c22-35 42-46 67-35 27 11 45 14 67-12v94H95v-47Z" className="fund-garden-hills" />
      <path d="M122 198v-80" className="fund-garden-stem" />
      <path d="M122 166c-30 0-40-18-36-35 24-2 37 10 36 35Z" className="fund-garden-leaf" />
      <path d="M122 147c-2-29 12-43 34-41 4 25-8 40-34 41Z" className="fund-garden-leaf upper" />
      <path d="M105 189h34l-4 35h-26l-4-35Z" className="fund-garden-pot" />
      <path d="M101 188h42v8h-42v-8Z" className="fund-garden-pot-rim" />
      <path d="M170 203h43v15h-43z" className="fund-garden-coins" />
      <ellipse cx="191.5" cy="203" rx="21.5" ry="6" className="fund-garden-coin-top" />
      <path d="M181 191h43v13h-43z" className="fund-garden-coins" />
      <ellipse cx="202.5" cy="191" rx="21.5" ry="6" className="fund-garden-coin-top" />
      <path d="M179 179h43v13h-43z" className="fund-garden-coins" />
      <ellipse cx="200.5" cy="179" rx="21.5" ry="6" className="fund-garden-coin-top" />
      <path d="M184 179h32M186 191h32M175 203h32" className="fund-garden-fine" />
      <path d="M48 224h224" className="fund-garden-ground" />
      <path d="m254 68 3-7 3 7 7 3-7 3-3 7-3-7-7-3 7-3ZM54 145l2-5 2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" className="fund-garden-spark" />
    </svg>
  );
}

const styles = `
.tp-funds .fund-switch { display:flex; background:var(--wash); border-radius:24px; padding:4px; margin-bottom:18px }
.tp-funds .fund-switch button { flex:1; min-height:40px; font-size:15px; font-weight:550; color:var(--sub); border-radius:22px }
.tp-funds .fund-switch button[aria-pressed=true] { background:var(--surface); color:var(--ink); box-shadow:var(--depth) }
.tp-funds .fund-create { display:flex; align-items:center; gap:5px; background:var(--soft); color:var(--accent); padding:9px 12px; border-radius:20px; font-size:14px; font-weight:550; min-height:40px }
.tp-funds .fund-intro { color:var(--sub); margin:0 0 27px; font-size:15px; line-height:1.55; letter-spacing:-.02em }
.tp-funds .fund-list { display:flex; flex-direction:column; gap:16px; padding-bottom:12px }
.tp-funds .fund-card { text-align:left; width:100%; min-width:0; border-radius:22px; background:var(--surface); padding:20px; display:block; position:relative; border:1px solid color-mix(in srgb,var(--fund-tone) 13%,var(--line)); overflow:hidden; transition:background .16s ease,transform .16s ease }
.tp-funds .fund-card::before { content:''; pointer-events:none; position:absolute; width:160px; height:160px; top:-104px; right:40px; border-radius:50%; border:1px solid color-mix(in srgb,var(--fund-tone) 17%,transparent); box-shadow:0 0 0 17px color-mix(in srgb,var(--fund-tone) 3%,transparent),0 0 0 35px color-mix(in srgb,var(--fund-tone) 2%,transparent) }
.tp-funds .fund-card:active { transform:scale(.99) }
.tp-funds .fund-card-head { display:flex; align-items:center; min-height:42px; gap:12px; margin-bottom:13px }
.tp-funds .fund-mark { color:var(--fund-tone); flex:none }
.tp-funds .fund-mark svg { display:block; stroke:currentColor; stroke-width:1.65; stroke-linecap:round; stroke-linejoin:round }
.tp-funds .fund-currency { margin-left:auto; color:var(--sub); font-size:14px; letter-spacing:.08em }
.tp-funds .fund-card h2 { font-size:20px; font-weight:550; letter-spacing:-.035em; line-height:1.3; margin:0 0 21px; overflow-wrap:anywhere; color:var(--ink) }
.tp-funds .fund-balance-label { color:var(--sub); font-size:14px; margin-bottom:5px }
.tp-funds .fund-balance { font-size:clamp(25px,7vw,34px); font-weight:500; line-height:1.18; letter-spacing:-.06em; overflow-wrap:anywhere; color:var(--ink); margin-bottom:24px }
.tp-funds .fund-balance.negative { color:var(--negative) }
.tp-funds .fund-goal-title { display:flex; justify-content:space-between; flex-wrap:wrap; gap:5px 10px; align-items:center; font-size:14px; color:var(--sub); margin-bottom:10px }
.tp-funds .fund-done { display:flex; align-items:center; gap:3px; color:var(--fund-tone); font-size:14px }
.tp-funds .fund-progress { height:5px; border-radius:6px; background:var(--wash); overflow:hidden }
.tp-funds .fund-progress > span { display:block; height:100%; background:var(--fund-tone); border-radius:inherit }
.tp-funds .fund-goal-numbers { display:flex; gap:6px; flex-wrap:wrap; color:var(--sub); margin-top:9px; font-size:14px; line-height:1.5 }
.tp-funds .fund-goal-numbers b { color:var(--ink); font-weight:500 }
.tp-funds .fund-no-goal { display:flex; align-items:center; gap:8px; color:var(--sub); font-size:14px; min-height:35px }
.tp-funds .fund-no-goal > span { width:5px; height:5px; background:var(--fund-tone); border-radius:50% }
.tp-funds .fund-movement { border-top:1px solid var(--line); margin-top:20px; padding-top:14px; display:flex; flex-wrap:wrap; gap:13px 22px; color:var(--sub); font-size:14px; line-height:1.35 }
.tp-funds .fund-movement > span { display:flex; flex-direction:column; gap:4px; min-width:0 }
.tp-funds .fund-movement b { color:var(--ink); font-size:14px; font-weight:500; overflow-wrap:anywhere }
.tp-funds .fund-target { margin-left:auto; text-align:right }
.tp-funds .fund-loading { color:var(--sub); padding:50px 0; text-align:center; font-size:14px }
.tp-funds .fund-guide button.tp-how { display:flex; margin:-7px 0 12px }
.tp-funds .fund-empty { display:flex; align-items:center; flex-direction:column; padding:24px 0 28px; text-align:center }
.tp-funds .fund-empty h2 { margin:13px 0 10px; color:var(--ink); font-size:21px; font-weight:550; line-height:1.3; letter-spacing:-.04em }
.tp-funds .fund-empty p { max-width:284px; margin:0 0 26px; font-size:14px; color:var(--sub); line-height:1.65 }
.tp-funds .fund-empty-create { display:flex; align-items:center; justify-content:center; gap:7px; color:var(--on-accent); background:var(--accent); border-radius:26px; font-size:14px; font-weight:550; min-height:48px; padding:0 24px }
.tp-funds .fund-garden { width:min(100%,290px); height:auto; overflow:visible }
.tp-funds .fund-garden-arch { fill:color-mix(in srgb,var(--accent) 4%,var(--paper)); stroke:var(--line); stroke-width:1.5 }
.tp-funds .fund-garden-inset { fill:color-mix(in srgb,var(--accent) 4%,var(--paper)); stroke:color-mix(in srgb,var(--accent) 18%,var(--line)); stroke-width:1 }
.tp-funds .fund-garden-fine { stroke:color-mix(in srgb,var(--accent) 23%,var(--line)); stroke-width:1 }
.tp-funds .fund-garden-sun { fill:color-mix(in srgb,#D4A270 37%,var(--paper)) }
.tp-funds .fund-garden-hills { fill:color-mix(in srgb,var(--positive) 7%,var(--paper)) }
.tp-funds .fund-garden-stem { stroke:var(--positive); stroke-width:2; stroke-linecap:round }
.tp-funds .fund-garden-leaf { fill:color-mix(in srgb,var(--positive) 57%,var(--paper)); stroke:var(--positive); stroke-width:1 }
.tp-funds .fund-garden-leaf.upper { fill:color-mix(in srgb,var(--positive) 28%,var(--paper)) }
.tp-funds .fund-garden-pot { fill:color-mix(in srgb,var(--accent) 55%,var(--paper)); stroke:var(--accent); stroke-width:1 }
.tp-funds .fund-garden-pot-rim { fill:color-mix(in srgb,var(--accent) 70%,var(--paper)); stroke:var(--accent); stroke-width:1 }
.tp-funds .fund-garden-coins { fill:color-mix(in srgb,#B9956E 64%,var(--paper)); stroke:color-mix(in srgb,#B9956E 90%,var(--ink)); stroke-width:1 }
.tp-funds .fund-garden-coin-top { fill:color-mix(in srgb,#E4C9A6 65%,var(--paper)); stroke:color-mix(in srgb,#B9956E 80%,var(--ink)); stroke-width:1 }
.tp-funds .fund-garden-ground { stroke:var(--line); stroke-width:1.5; stroke-linecap:round }
.tp-funds .fund-garden-spark { fill:color-mix(in srgb,var(--accent) 45%,var(--paper)) }
@media (max-width:350px) {
  .tp-funds .fund-create span { display:none }
  .tp-funds .fund-create { padding:9px; border-radius:50% }
  .tp-funds .fund-card { padding:17px }
  .tp-funds .fund-target { margin-left:0; text-align:left }
  .tp-funds .fund-empty { padding-top:10px }
}
@media (prefers-reduced-motion:reduce) { .tp-funds .fund-card { transition:none } }
`;
