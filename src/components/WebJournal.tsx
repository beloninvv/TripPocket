import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import type { SphereRow, TransactionType } from '../db/types';
import { categoryLabel } from '../lib/category';
import { formatAmount } from '../lib/currencies';
import { formatDayLabel, formatTime, startOfDay } from '../lib/date';
import type { TransactionWithCategory } from '../repositories/transactionsRepo';
import { journalAmount } from '../repositories/fundLedger';
import { useTheme } from '../theme/ThemeProvider';
import { MonthNav } from './WalletUI';
import { journalStyles } from './journalStyles';

type Props = {
  month: number;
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
  const [deleting, setDeleting] = useState<string | null>(null);
  const filtered = p.typeFilter !== null || p.sphereFilter !== null || p.query.trim().length > 0;
  const pending = p.transactions.some(tx => tx.fund_operation === 'purchase' && tx.fund_share == null);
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

  useEffect(() => {
    setLimit(PAGE_SIZE);
    root.current?.scrollTo({ top: 0 });
  }, [p.month, p.query, p.typeFilter, p.sphereFilter]);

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
    finally { setDeleting(null); }
  }

  return (
    <section className="tp-page tp-journal" ref={root} aria-label={t('expenses.title')}>
      <style>{journalStyles}</style>
      <div className="tp-content">
        <header className="tp-head">
          <h1>{t('expenses.title')}</h1>
          <MonthNav month={p.month} onChange={p.onMonth} />
        </header>
        <div className="journal-summary" aria-label={t('expenses.visibleTotals')}>
          <div>
            <span>{t('payment.totals')}</span>
            <strong>{formatAmount(expenses, p.home)}</strong>
          </div>
          <div>
            <span>{t('overview.income')}</span>
            <strong className="journal-positive">+{formatAmount(income, p.home)}</strong>
          </div>
        </div>
        <div className="journal-summary-caption">
          <span>{t(filtered ? 'expenses.filteredCount' : 'expenses.entryCount', { count: p.transactions.length })}</span>
          {filtered && <button className="journal-reset" onClick={p.onReset}>{t('expenses.reset')}</button>}
        </div>
        {pending && <p className="journal-warning" role="status">{t('payment.missing')}</p>}
        {missing > 0 && <p className="journal-warning" role="status">
          <Ionicons name="information-circle-outline" size={17} color={colors.warning} />
          {t('expenses.missingRates', { count: missing })}
        </p>}
        <div className="journal-search" role="search">
          <Ionicons name="search-outline" size={19} color={colors.textMuted} />
          <input type="search" value={p.query} onChange={(e) => p.onQuery(e.target.value)}
            aria-label={t('expenses.search')} placeholder={t('expenses.search')} autoComplete="off" />
          {p.query && <button aria-label={t('expenses.clearSearch')} onClick={() => p.onQuery('')}>
            <Ionicons name="close-circle" size={19} color={colors.textMuted} />
          </button>}
        </div>
        <div className="journal-filters" aria-label={t('expenses.filters')}>
          {([
            [null, t('common.all')], ['expense', t('overview.expense')], ['income', t('overview.income')],
          ] as const).map(([type, label]) => <button key={type ?? 'all'}
            aria-pressed={p.typeFilter === type && p.sphereFilter === null}
            onClick={() => p.onTypeFilter(type)}>{label}</button>)}
          {p.spheres.map((sphere) => <button key={sphere.id} aria-pressed={p.sphereFilter === sphere.id}
            onClick={() => p.onSphereFilter(p.sphereFilter === sphere.id ? null : sphere.id)}>
            {sphere.name}
          </button>)}
        </div>
        {p.loading && p.transactions.length === 0 ? <div className="journal-loading" role="status">
          {t('common.loading')}
        </div> : p.transactions.length === 0 ? <div className="journal-empty">
          <span className="journal-empty-icon"><Ionicons name={filtered ? 'search-outline' : 'receipt-outline'}
            size={28} color={colors.primary} /></span>
          <h2>{t(filtered ? 'expenses.noMatches' : 'expenses.empty')}</h2>
          <p>{t(filtered ? 'expenses.noMatchesHint' : 'expenses.emptyHint')}</p>
          <button onClick={filtered ? p.onReset : p.onAdd}>{t(filtered ? 'expenses.reset' : 'add.title')}</button>
        </div> : <div className="journal-days" aria-busy={p.loading}>
          {visibleDays.map((day) => <section key={day.date} className="journal-day">
            <header>
              <h2>{formatDayLabel(day.date, i18n.language, t('common.today'))}</h2>
              <span>{formatAmount(day.expense, p.home)}{day.missing > 0 && ' *'}</span>
            </header>
            {day.rows.map((tx) => {
              const isIncome = tx.type === 'income';
              const transfer = tx.fund_operation === 'deposit' || tx.fund_operation === 'return';
              const amount = journalAmount(tx, p.home);
              const category = categoryLabel({ name: tx.category_name, is_default: tx.category_is_default }, t);
              const tint = isIncome ? 'var(--positive)' : categoryColor(tx.category_id);
              return <article className="journal-row" key={tx.id}>
                <button className="journal-record" onClick={() => p.onEdit(tx)}>
                  <span className="journal-category-icon" style={{ '--journal-tint': tint } as CSSProperties}>
                    <Ionicons name={(tx.category_icon || 'pricetag-outline') as keyof typeof Ionicons.glyphMap}
                      size={20} color="currentColor" />
                  </span>
                  <span className="journal-record-text">
                    <strong>{category}</strong>
                    {tx.fund_operation && <span className="journal-fund">{t(tx.fund_operation === 'purchase'
                      ? 'payment.fund' : tx.fund_operation === 'deposit' ? 'payment.toFund' : 'payment.fromFund')}</span>}
                    <small>{formatTime(tx.spent_at, i18n.language)}
                      {tx.sphere_name ? ' · ' + tx.sphere_name : ''}
                      {tx.trip_id ? ' · ✈' : ''}{tx.note ? ' · ' + tx.note : ''}
                    </small>
                  </span>
                  <span className={'journal-amount' + (isIncome ? ' journal-positive' : '')}>
                    <strong>{transfer ? '↔ ' : isIncome ? '+' : '−'}{formatAmount(tx.amount, tx.currency)}</strong>
                    {tx.fund_operation === 'purchase' && <small>{tx.fund_share == null
                      ? t('fundReport.indicateShare') : t('fundReport.personalShare', { amount: formatAmount(tx.fund_share, tx.currency) })}</small>}
                    {!transfer && tx.fund_share !== null && tx.currency !== p.home && <small>{amount === null
                      ? t('expenses.noRate') : '≈ ' + formatAmount(amount, p.home)}</small>}
                  </span>
                </button>
                <button className="journal-delete" aria-label={t('expenses.deleteEntry', { category })}
                  disabled={deleting !== null} onClick={() => void remove(tx)}>
                  <Ionicons name="trash-outline" size={16} color="currentColor" />
                </button>
              </article>;
            })}
          </section>)}
          {hasMore && <div ref={sentinel} className="journal-more">
            <button onClick={() => setLimit((current) => current + PAGE_SIZE)}>{t('expenses.more')}</button>
          </div>}
        </div>}
      </div>
    </section>
  );
}
