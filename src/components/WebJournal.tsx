import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { SphereRow, TransactionType } from '../db/types';
import { categoryLabel } from '../lib/category';
import { formatAmount } from '../lib/currencies';
import { formatDayLabel, startOfDay } from '../lib/date';
import type { TransactionWithCategory } from '../repositories/transactionsRepo';
import { journalAmount } from '../repositories/fundLedger';
import { useTheme } from '../theme/ThemeProvider';
import { MonthNav, ProfileButton } from './WalletUI';
import { journalStyles } from './journalStyles';
import { useUpdateHold } from './WebPilotStatus';

type Props = {
  month: number;
  lastDate: number | null;
  targetId: string | null;
  onLocated: () => void;
  onMonth: (month: number) => void;
  home: string;
  transactions: TransactionWithCategory[];
  loading: boolean;
  spheres: SphereRow[];
  typeFilter: TransactionType | null;
  sphereFilter: string | null;
  query: string;
  onQuery: (query: string) => void;
  onTypeFilter: (type: TransactionType | null) => void;
  onSphereFilter: (sphere: string | null) => void;
  onReset: () => void;
  onEdit: (row: TransactionWithCategory) => void;
  onDelete: (transaction: TransactionWithCategory) => Promise<void>;
  onAdd: () => void;
};

type Day = { date: number; expense: number; missing: number; rows: TransactionWithCategory[] };
const PAGE_SIZE = 80;
const iconColors = ['var(--accent)', 'var(--positive)', '#B17A42', '#7483B4', '#B66E88', '#6E9791'];

function categoryColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return iconColors[(hash >>> 0) % iconColors.length];
}

export function WebJournal(p: Props) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const root = useRef<HTMLElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [searchOpen, setSearchOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [revealedId, setRevealedId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  useUpdateHold(!!deleting || !!revealedId || (searchOpen && !!p.query));
  const typeOptions = [
    [null, t('common.all')], ['expense', t('overview.expense')], ['income', t('overview.income')],
  ] as const;
  function sphereLabel(sphere?: SphereRow) {
    if (!sphere) return t('add.sphere');
    const name = sphere.name.trim().toLowerCase();
    return typeOptions.some(([, label]) => label.toLowerCase() === name)
      ? `${t('add.sphere')} · ${sphere.name}` : sphere.name;
  }
  // A sphere already implies expenses. Show only the user's explicit choice.
  const activeFilter = p.sphereFilter !== null
    ? sphereLabel(p.spheres.find(sphere => sphere.id === p.sphereFilter))
    : typeOptions.find(([type]) => type !== null && type === p.typeFilter)?.[1] ?? null;
  const filtered = activeFilter !== null || p.query.trim().length > 0;
  const pending = p.transactions.some(tx => tx.fund_operation === 'purchase' && tx.fund_share == null);
  const awaitingRows = p.loading && p.transactions.length === 0;
  const { days, expenses, income, missing } = useMemo(() => {
    const grouped = new Map<number, Day>();
    let expenseTotal = 0;
    let incomeTotal = 0;
    let unknown = 0;
    for (const tx of p.transactions) {
      const date = startOfDay(tx.spent_at);
      let day = grouped.get(date);
      if (!day) {
        day = { date, expense: 0, missing: 0, rows: [] };
        grouped.set(date, day);
      }
      day.rows.push(tx);
      const amount = journalAmount(tx, p.home);
      if (amount === null) {
        unknown++;
        if (tx.type === 'expense') day.missing++;
      } else if (tx.type === 'expense') {
        day.expense += amount;
        expenseTotal += amount;
      } else incomeTotal += amount;
    }
    return { days: [...grouped.values()], expenses: expenseTotal, income: incomeTotal, missing: unknown };
  }, [p.transactions, p.home]);
  const visibleDays = useMemo(() => {
    let left = limit;
    const result: Day[] = [];
    for (const day of days) {
      if (left <= 0) break;
      result.push({ ...day, rows: day.rows.slice(0, left) });
      left -= day.rows.length;
    }
    return result;
  }, [days, limit]);
  const hasMore = limit < p.transactions.length;

  // Tabs stay mounted. Preserve the reader's place, but never carry an
  // exposed destructive action across navigation or a background resume.
  useFocusEffect(useCallback(() => {
    const hideAction = () => { if (document.hidden) setRevealedId(null); };
    document.addEventListener('visibilitychange', hideAction);
    return () => {
      document.removeEventListener('visibilitychange', hideAction);
      setRevealedId(null);
    };
  }, []));

  useEffect(() => {
    setLimit(PAGE_SIZE);
    setRevealedId(null);
    root.current?.scrollTo({ top: 0 });
  }, [p.month, p.query, p.typeFilter, p.sphereFilter]);

  useEffect(() => {
    if (!p.targetId) return;
    setSearchOpen(false);
    setFiltersOpen(false);
    if (p.loading) return;
    // A backdated save can be below the first page of an already busy month.
    const index = p.transactions.findIndex(row => row.id === p.targetId);
    if (index >= limit) {
      setLimit(index + 1);
      return;
    }
    const button = root.current?.querySelector<HTMLButtonElement>('.journal-record[data-saved]');
    if (!button) return;
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: 'center' });
    p.onLocated();
  }, [p.targetId, p.loading, p.transactions, limit, p.onLocated]);

  useEffect(() => {
    if (!hasMore || !sentinel.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setLimit((current) => current + PAGE_SIZE);
    }, { root: root.current, rootMargin: '240px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [hasMore, limit]);

  async function remove(tx: TransactionWithCategory) {
    if (deleting) return;
    setDeleting(tx.id);
    try { await p.onDelete(tx); }
    finally { setDeleting(null); setRevealedId(null); }
  }

  return (
    <section className="tp-page tp-journal" ref={root} aria-label={t('expenses.title')}>
      <style>{journalStyles}</style>
      <div className="tp-content">
        <header className="tp-head">
          <h1>{t('expenses.title')}</h1>
          <div className="journal-head-actions">
            <MonthNav month={p.month} lastDate={p.loading ? undefined : p.lastDate} onChange={p.onMonth} />
            <ProfileButton />
          </div>
        </header>
        <div className="journal-summary" aria-label={t('expenses.visibleTotals')} aria-busy={awaitingRows}>
          <div>
            <span>{t('payment.totals')}</span>
            <strong>{awaitingRows ? '…' : formatAmount(expenses, p.home)}</strong>
          </div>
          <div>
            <span>{t('overview.income')}</span>
            <strong className="journal-positive">{awaitingRows ? '…' : '+' + formatAmount(income, p.home)}</strong>
          </div>
        </div>
        {pending && <p className="journal-warning" role="status">{t('payment.missing')}</p>}
        {missing > 0 && <p className="journal-warning" role="status">
          <Ionicons name="information-circle-outline" size={17} color={colors.warning} />
          {t('expenses.missingRates', { count: missing })}
        </p>}
        <div className="journal-tools">
          <span>{awaitingRows ? '…' : t(filtered ? 'expenses.filteredCount' : 'expenses.entryCount', { count: p.transactions.length })}</span>
          <div>
            <button type="button" className="journal-tool" aria-label={t('appleJournal.searchToggle')}
              aria-expanded={searchOpen || !!p.query} aria-controls="journal-search"
              onClick={() => { setSearchOpen(!searchOpen); if (searchOpen) p.onQuery(''); }}>
              <Ionicons name="search-outline" size={21} color="currentColor" />
            </button>
            <button type="button" className="journal-tool" aria-label={t('appleJournal.filterToggle')}
              aria-expanded={filtersOpen} aria-controls="journal-filters" aria-pressed={activeFilter !== null}
              onClick={() => setFiltersOpen(!filtersOpen)}>
              <Ionicons name="options-outline" size={21} color="currentColor" />
            </button>
          </div>
        </div>
        {(searchOpen || !!p.query) && <div id="journal-search" className="journal-search" role="search">
          <Ionicons name="search-outline" size={19} color={colors.textMuted} />
          <input type="search" value={p.query} onChange={(e) => p.onQuery(e.target.value)} autoFocus={searchOpen}
            aria-label={t('expenses.search')} placeholder={t('expenses.search')} autoComplete="off" />
          {p.query && <button aria-label={t('expenses.clearSearch')} onClick={() => p.onQuery('')}>
            <Ionicons name="close-circle" size={19} color={colors.textMuted} />
          </button>}
        </div>}
        {filtersOpen && <div id="journal-filters" className="journal-filters" aria-label={t('expenses.filters')}>
          {typeOptions.map(([type, label]) => <button key={type ?? 'all'}
            aria-pressed={p.typeFilter === type && p.sphereFilter === null}
            onClick={() => p.onTypeFilter(type)}>{label}</button>)}
          {p.spheres.map((sphere) => <button key={sphere.id} aria-pressed={p.sphereFilter === sphere.id}
            onClick={() => p.onSphereFilter(p.sphereFilter === sphere.id ? null : sphere.id)}>
            {sphereLabel(sphere)}
          </button>)}
        </div>}
        {filtered && <div className="journal-active-filters">
          {!filtersOpen && activeFilter !== null && <button type="button" className="journal-remove-filter"
            aria-label={t('appleJournal.removeFilter', { name: activeFilter })} title={activeFilter}
            onClick={() => p.sphereFilter !== null ? p.onSphereFilter(null) : p.onTypeFilter(null)}>
            <span>{activeFilter}</span>
            <Ionicons name="close" size={16} color="currentColor" />
          </button>}
          <button type="button" className="journal-reset" onClick={p.onReset}>{t('expenses.reset')}</button>
        </div>}
        {awaitingRows ? <div className="journal-loading" role="status">
          {t('common.loading')}
        </div> : p.transactions.length === 0 ? <div className="journal-empty">
          <span className="journal-empty-icon"><Ionicons name={filtered ? 'search-outline' : 'receipt-outline'}
            size={28} color={colors.primary} /></span>
          <h2>{t(filtered ? 'expenses.noMatches' : 'expenses.empty')}</h2>
          <p>{t(filtered ? 'expenses.noMatchesHint' : 'expenses.emptyHint')}</p>
          {!filtered && <button onClick={p.onAdd}>{t('add.title')}</button>}
        </div> : <div className="journal-days" aria-busy={p.loading}>
          {visibleDays.map((day) => <section key={day.date} className="journal-day">
            <header>
              <h2>{formatDayLabel(day.date, i18n.language, t('common.today'))}</h2>
              <span>{formatAmount(day.expense, p.home)}{day.missing > 0 && ' *'}</span>
            </header>
            <div className="journal-day-card">{day.rows.map((tx) => {
              const isIncome = tx.type === 'income';
              const transfer = tx.fund_operation === 'deposit' || tx.fund_operation === 'return';
              const amount = journalAmount(tx, p.home);
              const category = categoryLabel({ name: tx.category_name, is_default: tx.category_is_default }, t);
              const tint = isIncome ? 'var(--positive)' : categoryColor(tx.category_id);
              const payment = tx.payment_method;
              return <SwipeRecord key={tx.id} opened={!tx.fund_archived && revealedId === tx.id}
                saved={tx.id === p.targetId}
                readOnly={tx.fund_archived} disabled={deleting !== null}
                onReveal={(opened) => setRevealedId(opened ? tx.id : null)} onEdit={() => p.onEdit(tx)}
                onDelete={() => void remove(tx)} deleteLabel={t('expenses.deleteEntry', { category })}>
                  <span className="journal-category-icon" style={{ '--journal-tint': tint } as CSSProperties}>
                    <Ionicons name={(tx.category_icon || 'pricetag-outline') as keyof typeof Ionicons.glyphMap}
                      size={20} color="currentColor" />
                  </span>
                  <span className="journal-record-text">
                    <strong>{category}</strong>
                    {tx.fund_operation && <small className="journal-meta">
                      {tx.sphere_name && <span>{tx.sphere_name} · </span>}
                      <span className="journal-fund">{t(tx.fund_operation === 'purchase'
                        ? 'payment.fund' : tx.fund_operation === 'deposit' ? 'payment.toFund' : 'payment.fromFund')}</span>
                      {tx.fund_archived && <span> · {t('funds.archived')}</span>}
                    </small>}
                    {(tx.note || tx.trip_id) && <small className="journal-note">{tx.trip_id ? '✈ ' : ''}{tx.note || t('trips.title')}</small>}
                    {!tx.fund_operation && (tx.sphere_name || (!isIncome && payment)) && <small className="journal-meta">
                      {tx.sphere_name && <span>{tx.sphere_name}</span>}
                      {!isIncome && payment && <span className="journal-payment">
                        {tx.sphere_name && ' · '}<Ionicons name={payment === 'cash' ? 'cash-outline' : 'card-outline'} size={13} color="currentColor" />
                        {t(payment === 'cash' ? 'payment.cash' : 'payment.card')}
                      </span>}
                    </small>}
                  </span>
                  <span className={'journal-amount' + (isIncome ? ' journal-positive' : '')}>
                    <strong>{transfer ? '↔ ' : isIncome ? '+' : '−'}{formatAmount(tx.amount, tx.currency)}</strong>
                    {tx.fund_operation === 'purchase' && tx.fund_share !== tx.amount && <small>{tx.fund_share == null
                      ? t('fundReport.indicateShare') : t('fundReport.personalShare', { amount: formatAmount(tx.fund_share, tx.currency) })}</small>}
                    {!transfer && (tx.fund_operation !== 'purchase' || tx.fund_share != null) && tx.currency !== p.home && <small>{amount === null
                      ? t('expenses.noRate') : '≈ ' + formatAmount(amount, p.home)}</small>}
                  </span>
              </SwipeRecord>;
            })}</div>
          </section>)}
          {hasMore && <div ref={sentinel} className="journal-more">
            <button onClick={() => setLimit((current) => current + PAGE_SIZE)}>{t('expenses.more')}</button>
          </div>}
        </div>}
      </div>
    </section>
  );
}

// Native vertical panning remains available; capture only a deliberate horizontal swipe.
function SwipeRecord({ opened, disabled, readOnly, saved, onReveal, onEdit, onDelete, deleteLabel, children }: {
  opened: boolean;
  saved: boolean;
  disabled: boolean;
  readOnly?: boolean;
  onReveal: (opened: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
  deleteLabel: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const gesture = useRef<{
    id: number; x: number; y: number; initial: number; direction: 'pending' | 'horizontal' | 'vertical';
  } | null>(null);
  const skipClick = useRef(false);
  const [offset, setOffset] = useState<number | null>(null);
  if (readOnly) return <article className="journal-row">
    <button type="button" className="journal-record" data-saved={saved || undefined} onClick={onEdit}>{children}</button>
  </article>;
  function move(event: PointerEvent<HTMLButtonElement>) {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId || active.direction === 'vertical') return;
    const dx = event.clientX - active.x;
    const dy = event.clientY - active.y;
    if (active.direction === 'pending') {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 12) return;
      // Some browsers still send a click at the end of a short scroll.
      skipClick.current = true;
      if (Math.abs(dx) <= Math.abs(dy) * 1.3) { active.direction = 'vertical'; return; }
      active.direction = 'horizontal';
    }
    setOffset(Math.max(-84, Math.min(0, active.initial + dx)));
  }
  function finish(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId) return;
    if (!cancelled && active.direction === 'horizontal') {
      onReveal(active.initial + event.clientX - active.x < -38);
    }
    gesture.current = null;
    setOffset(null);
  }
  return <article className={`journal-row${opened ? ' reveal' : ''}${offset !== null ? ' dragging' : ''}`}>
    <button type="button" className="journal-delete" aria-label={deleteLabel} tabIndex={opened ? 0 : -1}
      aria-hidden={!opened} disabled={disabled || !opened} onClick={onDelete}>{t('common.delete')}</button>
    <button type="button" className="journal-record" data-saved={saved || undefined}
      style={offset === null ? undefined : { transform: `translateX(${offset}px)` }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0 || disabled) return;
        skipClick.current = false;
        gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, initial: opened ? -84 : 0, direction: 'pending' };
        event.currentTarget.setPointerCapture(event.pointerId);
      }} onPointerMove={move} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)}
      onLostPointerCapture={event => {
        if (event.target === event.currentTarget) finish(event, true);
      }}
      onContextMenu={event => { event.preventDefault(); onReveal(true); }}
      onKeyDown={event => {
        if (event.key === 'Delete' || event.key === 'Backspace' || event.key === 'ArrowLeft') {
          event.preventDefault(); onReveal(true);
        } else if (event.key === 'Escape' || event.key === 'ArrowRight') onReveal(false);
      }}
      onClick={event => {
        if (disabled || (event.detail > 0 && skipClick.current)) { skipClick.current = false; return; }
        if (opened) onReveal(false); else onEdit();
      }}>{children}</button>
  </article>;
}
