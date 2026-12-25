import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FundEntryRow, FundRow } from '../db/types';
import { useSpheres } from '../hooks/data';
import { formatAmount } from '../lib/currencies';
import { formatMonth } from '../lib/date';
import { previewFundPayments } from '../services/fundPreview';

export function FundPreview({ fund, entries }: { fund: FundRow; entries: FundEntryRow[] }) {
  const { t, i18n } = useTranslation();
  const { spheres } = useSpheres();
  const [category, setCategory] = useState('');
  const [sphereId, setSphereId] = useState('sphere_major');
  const sphere = spheres.find(s => s.id === sphereId);
  const preview = useMemo(() => previewFundPayments(fund, entries), [fund, entries]);
  if (!preview.count) return null;
  const money = (amount: number) => formatAmount(amount, fund.currency);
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
      <input value={category} placeholder={t('funds.namePlaceholder')} maxLength={70}
        onChange={event => setCategory(event.target.value)} />
    </label>
    <h3>{sphere?.name ?? t('overview.noSphere')} · {category.trim() || t('common.category')}</h3>
    <div><span>{t('preview.count', { count: preview.count })}</span><b>{money(preview.purchases)}</b></div>
    {preview.periods.map(([month, period]) => <div key={month}>
      <span>{formatMonth(month, i18n.language)} · {period.count}</span><b>{money(period.purchases)}</b>
    </div>)}
    <div><span>{t('preview.remaining')}</span><b>{money(preview.balance)}</b></div>
    <p>{t('preview.wallet')}</p>
  </details>;
}
