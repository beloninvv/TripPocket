import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FundEntryRow, FundRow } from '../db/types';
import { useSpheres } from '../hooks/data';
import { formatAmount } from '../lib/currencies';
import { formatDay, formatMonth } from '../lib/date';
import { parsePersonalShare, previewFundPayments } from '../services/fundPreview';

export function FundPreview({ fund, entries }: { fund: FundRow; entries: FundEntryRow[] }) {
  const { t, i18n } = useTranslation();
  const { spheres } = useSpheres();
  const [category, setCategory] = useState('');
  const [sphereId, setSphereId] = useState('sphere_major');
  const sphere = spheres.find(s => s.id === sphereId);
  const [inputs, setInputs] = useState(new Map<string, string>());
  const preview = useMemo(() => {
    const shares = new Map<string, number | null>();
    for (const entry of entries) {
      const input = inputs.get(entry.id);
      if (input != null) shares.set(entry.id, parsePersonalShare(input, entry.amount));
    }
    return previewFundPayments(fund, entries, undefined, shares);
  }, [fund, entries, inputs]);
  if (!preview.count) return null;
  const money = (amount: number) => formatAmount(amount, fund.currency);
  const change = (id: string, value: string) => setInputs(old => new Map(old).set(id, value));
  return <details className="fd-card fd-preview">
    <summary>{t('preview.title')}</summary>
    <p>{t('preview.note')}</p>
    <label>{t('add.sphere')}
      <select value={sphere?.id ?? ''} onChange={event => setSphereId(event.target.value)}>
        <option value="">{t('overview.noSphere')}</option>
        {spheres.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </label>
    <label>{t('common.category')}
      <input className="fd-category" value={category} placeholder={t('funds.namePlaceholder')} maxLength={70}
        onChange={event => setCategory(event.target.value)} />
    </label>
    <h3>{sphere?.name ?? t('overview.noSphere')} · {category.trim() || t('common.category')}</h3>
    <div><span>{t('preview.count', { count: preview.count })}</span><b>{money(preview.purchases)}</b></div>
    <div className="fd-personal" aria-live="polite">
      <span>{t('preview.personal')}</span>
      <b>{preview.personalSpending == null ? t('preview.pending', { count: preview.pending }) : money(preview.personalSpending)}</b>
    </div>
    <details className="fd-shares" open={preview.payments.some(p => p.entry.source == null)}>
      <summary>{t('preview.byPurchase')}</summary>
      {preview.payments.map(({ entry, share }) => {
        const value = inputs.get(entry.id) ?? (share == null ? '' : String(share));
        const invalid = share == null && !!value;
        return <section key={entry.id} className="fd-share">
          <strong>{entry.note || t('funds.spend')} · {money(entry.amount)}</strong>
          <small>{formatDay(entry.spent_at, i18n.language)} · {t(`funds.source_${entry.source ?? 'common'}`)}</small>
          <label>{t('preview.share')} · {fund.currency}
            <input inputMode="decimal" value={value} aria-invalid={invalid} placeholder={t('preview.enter')}
              onChange={event => change(entry.id, event.target.value)} />
          </label>
          {invalid && <small role="alert">{t('preview.invalid', { max: money(entry.amount) })}</small>}
          <button type="button" onClick={() => change(entry.id, String(entry.amount))}>{t('preview.all')}</button>
          <button type="button" onClick={() => change(entry.id, '0')}>{t('preview.none')}</button>
        </section>;
      })}
    </details>
    {preview.periods.map(([month, period]) => <div key={month} className="fd-month">
      <span>{formatMonth(month, i18n.language)} · {period.count}</span><b>{money(period.purchases)}</b>
      <small>{t('preview.share')} · {period.pending ? t('preview.pending', { count: period.pending }) : money(period.own)}</small>
    </div>)}
    <div><span>{t('preview.remaining')}</span><b>{money(preview.balance)}</b></div>
    <p>{t('preview.wallet')}</p>
  </details>;
}
