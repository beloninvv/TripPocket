import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { categoryLabel } from '../lib/category';
import { formatAmount } from '../lib/currencies';
import { formatDay, startOfDay } from '../lib/date';
import type { TransactionWithCategory } from '../repositories/transactionsRepo';
import { compareSpending, monthProjection, monthRanges, recurringCandidates, type DateRange } from '../services/spendingInsights';
import type { SpendingFilter } from '../services/spendingReport';

function isoDate(timestamp: number) {
  const d = new Date(timestamp);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

type Props = {
  unresolved: { spent_at: number }[]; rows: TransactionWithCategory[]; home: string; filter: SpendingFilter; today: number; month: number;
};

export function SpendingInsights({ rows, unresolved, home, filter, today, month }: Props) {
  const { t, i18n } = useTranslation();
  const cash = (n: number) => formatAmount(n, home);
  const localMonth = new Date(today).setDate(1) === month;
  const [custom, setCustom] = useState<[DateRange, DateRange] | null>(null);
  const defaults = useMemo(() => monthRanges(month, today), [month, today]);
  const ranges = custom ?? defaults;
  const comparable = ranges.every(range => range.from <= range.through && range.through <= today);
  const missingShare = unresolved.some(row => ranges.some(range =>
    row.spent_at >= range.from && startOfDay(row.spent_at) <= range.through));
  const result = useMemo(() => comparable && !missingShare ? compareSpending(rows, home, filter, ranges) : null,
    [rows, home, filter.sphere, filter.skipTrips, ranges, comparable, missingShare]);
  const forecast = useMemo(() => localMonth && !custom ? monthProjection(
    rows.filter(row => (!filter.skipTrips || !row.trip_id) && (!filter.sphere || filter.sphere === row.sphere_id)),
    home, today) : null, [rows, home, today, localMonth, filter.sphere, filter.skipTrips, custom]);
  const lead = result?.status === 'ok' ? result.changes[0] : null;
  const rangeLabel = (range: DateRange) => {
    const date = (d: number) => custom ? new Date(d).toLocaleDateString(i18n.language, {
      day: '2-digit', month: '2-digit', year: '2-digit',
    }) : formatDay(d, i18n.language);
    return date(range.from) + (range.from === range.through ? '' : ' – ' + date(range.through));
  };
  return <section className="insights">
    <div className="report-line">
      <h2>{t('insights.title')}</h2>
      <button onClick={() => setCustom(custom ? null : defaults)} aria-expanded={!!custom}>
        <span aria-hidden="true"><Ionicons name="calendar-outline" size={16} color="currentColor" /></span>
        {t(custom ? 'insights.reset' : 'insights.dates')}
      </button>
    </div>
    {custom && custom.map((range, i) => <fieldset key={i}>
      <legend>{t(i === 0 ? 'insights.first' : 'insights.second')}</legend>
      {(['from', 'through'] as const).map(field => <label key={field}>
        {t('insights.' + field)}
        <input type="date" value={isoDate(range[field])} max={isoDate(today)} required
          onChange={event => {
            if (!event.target.value) return;
            const updated: [DateRange, DateRange] = [...custom];
            updated[i] = { ...range, [field]: new Date(event.target.value + 'T00:00:00').getTime() };
            setCustom(updated);
          }} />
      </label>)}
    </fieldset>)}
    {missingShare ? <p role="status">{t('payment.missing')}</p> : !result ? <p role="status">{t('insights.invalid')}</p> : result.status === 'ok' ? <>
      <div className="insight-totals">
        {ranges.map((range, i) => <div key={i}>
          <small>{rangeLabel(range)}</small>
          <b>{cash(i ? result.prior : result.total)}</b>
        </div>)}
      </div>
      {lead && <div className="insight-lead">
        <small>{t('insights.top')}</small>
        <b>{categoryLabel({ name: lead.category.name, is_default: lead.category.isDefault }, t)}</b>
        <b className={lead.delta > 0 ? 'up' : 'down'}>{lead.delta > 0 ? '+' : '−'}{cash(Math.abs(lead.delta))}</b>
        <p>{t('insights.purchases', { now: lead.now, then: lead.then })}
          {lead.average != null && lead.priorAverage != null &&
            ' ' + t('insights.ticket', { now: cash(lead.average), then: cash(lead.priorAverage) })}</p>
      </div>}
      {!lead && <p>{t('report.flat')}</p>}
    </> : <p>{t(result.status === 'missing' ? 'analytics.ratesMissing' : 'insights.empty')}</p>}
    {forecast && <details className="pace">
      <summary><span>{t('insights.forecast')}</span><b>≈ {cash(Math.round(forecast.estimated))}</b></summary>
      <p>{t('insights.formula', { elapsed: forecast.elapsed, length: forecast.length })}</p>
    </details>}
  </section>;
}

export function RecurringPayments({ rows, today }: Pick<Props, 'rows' | 'today'>) {
  const { t } = useTranslation();
  const entries = useMemo(() => recurringCandidates(rows, today), [rows, today]);
  if (!entries.length) return null;
  return <section className="report-section">
    <h2>{t('insights.regular')}</h2>
    <p>{t('insights.regularWhy')}</p>
    {entries.map(row => <div className="report-line" key={row.id}>
      <span>{row.note}</span><b>{formatAmount(row.amount, row.currency)}</b>
    </div>)}
  </section>;
}
