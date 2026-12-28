import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { FundEntryRow, FundRow } from '../db/types';
import { formatAmount } from '../lib/currencies';
import { computeFundStats } from '../services/analytics';
import { HelpSheet } from './HelpSheet';
import { TripArtwork } from './TripArtwork';
import { exampleStyles } from './exampleStyles';

type Topic = 'fund' | 'trip';

export function HowItWorks({ topic }: { topic: Topic }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return <>
    <button className="tp-how" type="button" aria-label={t('guide.how')} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Ionicons name="help-circle-outline" size={19} color="currentColor" />
      {t('guide.how')}
    </button>
    {open && <HelpSheet title={t(topic === 'fund' ? 'guide.fundTitle' : 'guide.tripTitle')} onClose={close}>
      <style>{exampleStyles}</style>
      <p className="sheet-tip">{t('guide.example')}</p>
      {topic === 'fund' ? <FundExample close={close} /> : <TripExample close={close} />}
    </HelpSheet>}
  </>;
}

const rub = (n: number) => formatAmount(n, 'RUB');

// Only the pure report calculation sees these rows. There is intentionally no
// wallet, repository, navigation to an entry form or persistence in this demo.
const fund: FundRow = {
  user_id: 'demo', id: 'example', name: '', currency: 'RUB', budget: null,
  goal: null, target_date: null, created_at: 0,
};
const deposit: FundEntryRow = {
  user_id: fund.user_id, fund_id: fund.id, id: 'deposit', type: 'deposit',
  amount: 10000, source: 'me', note: null, spent_at: 0, created_at: 0,
};
const paint = 2000;
const part = 800;
const giveBack = 1000;

function FundExample({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState(0);
  const [shared, setShared] = useState(false);
  const entries: FundEntryRow[] = [
    deposit,
    { ...deposit, id: 'paint', amount: paint, type: 'expense', source: shared ? null : 'me', personal_amount: shared ? part : paint },
    { ...deposit, id: 'return', amount: giveBack, type: 'expense', is_return: 1 },
  ];
  const stats = computeFundStats(fund, entries.slice(0, step));
  const actions = [
    t('guide.deposit', { amount: rub(deposit.amount) }),
    t('guide.buy', { amount: rub(paint) }),
    t('guide.takeBack', { amount: rub(giveBack) }),
  ];
  const finished = step === actions.length;

  return <>
    <div className="example-fund" aria-live="polite" aria-atomic="true">
      <div className="example-label">
        <Ionicons name="leaf-outline" size={21} color="currentColor" />
        {t('funds.balance')}
      </div>
      <strong>{rub(stats.balance)}</strong>
      <div className="example-pair">
        <div>{t('fundReport.personalProgress')}<b>{rub(stats.own)}</b></div>
        <div>{t('payment.totals')}<b>{rub(stats.personalSpent)}</b></div>
      </div>
    </div>
    <div className="example-explain" aria-live="polite">
      <h3>{t(['guide.start', 'guide.deposited', 'guide.purchased', 'guide.returned'][step])}</h3>
      <p>{t(['guide.startHint', 'guide.depositedHint', shared ? 'guide.sharedHint' : 'guide.purchasedHint', 'guide.returnedHint'][step])}</p>
    </div>
    {step === 2 && <div className="example-share" role="group" aria-label={t('payment.shareTitle')}>
      <button type="button" aria-pressed={!shared} onClick={() => setShared(false)}>{t('payment.all')}</button>
      <button type="button" aria-pressed={shared} onClick={() => setShared(true)}>{t('guide.myPart', { amount: rub(part) })}</button>
    </div>}
    <div className="sheet-actions">
      {step > 0 && <button className="sheet-link" type="button" onClick={() => {
        setShared(false);
        setStep(finished ? 0 : step - 1);
      }}>{t(finished ? 'guide.restart' : 'guide.back')}</button>}
      <button className="sheet-main" type="button" onClick={() => finished ? close() : setStep(step + 1)}>
        {finished ? t('common.done') : actions[step]}
      </button>
    </div>
  </>;
}

function TripExample({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const [linked, setLinked] = useState(false);
  const budget = 30000;
  const lunch = 1200;
  return <>
    <div className="example-trip">
      <TripArtwork seed="kazan" />
      <div className="example-trip-copy" aria-live="polite" aria-atomic="true">
        <span>{t('guide.tripBudget', { amount: rub(budget) })}</span>
        <strong>{rub(linked ? budget - lunch : budget)}</strong>
        <span>{t('trips.remaining')}</span>
      </div>
    </div>
    <div className="example-meal">
      <div><span>{t('guide.lunch')}</span><b>{rub(lunch)}</b></div>
      <button type="button" role="switch" aria-label={t('add.linkTrip')} aria-checked={linked} onClick={() => setLinked(!linked)}>
        <Ionicons name="airplane-outline" size={19} color="currentColor" />
        <span>{t('add.linkTrip')}</span><i />
      </button>
    </div>
    <div className="example-explain" aria-live="polite">
      <h3>{t(linked ? 'guide.inBoth' : 'guide.inJournal')}</h3>
      <p>{t(linked ? 'guide.inBothHint' : 'guide.inJournalHint')}</p>
    </div>
    <div className="sheet-actions">
      <button className="sheet-main" type="button" onClick={close}>{t('common.done')}</button>
    </div>
  </>;
}
