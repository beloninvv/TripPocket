import { ProfileButton } from './WalletUI';
import { Ionicons } from '@expo/vector-icons';
import { useMemo, useRef, useState } from 'react';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import type { TripRow } from '../db/types';
import { useTransactions } from '../hooks/data';
import { formatAmount } from '../lib/currencies';
import { computeTripStats } from '../services/analytics';
import type { TransactionWithCategory } from '../repositories/transactionsRepo';
import { assertWriteIdentity, captureWriteIdentity } from '../services/accountGuard';
import { notify } from './feedback';
import { HowItWorks } from './HowItWorks';
import { TripArtwork } from './TripArtwork';
import { tripStyles } from './tripStyles';

type Props = {
  trips: TripRow[];
  active: TripRow | null;
  loading: boolean;
  onToggle: (id: string) => Promise<void>;
};

export function WebTrips({ trips, active, loading, onToggle }: Props) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { transactions, loading: transactionsLoading } = useTransactions({ withTrip: true, type: 'expense' });
  const [busy, setBusy] = useState(false);
  const changing = useRef(false);
  const cards = useMemo(() => {
    const grouped = new Map<string, TransactionWithCategory[]>();
    for (const tx of transactions) {
      if (!tx.trip_id) continue;
      const rows = grouped.get(tx.trip_id) ?? [];
      rows.push(tx);
      grouped.set(tx.trip_id, rows);
    }
    return [...trips].sort((a, b) => Number(b.id === active?.id) - Number(a.id === active?.id))
      .map((trip) => ({ trip, stats: computeTripStats(trip, grouped.get(trip.id) ?? []) }));
  }, [trips, active?.id, transactions]);

  function dateLabel(trip: TripRow) {
    const date = (timestamp: number) => new Date(timestamp).toLocaleDateString(i18n.language, {
      day: 'numeric', month: 'short', year: 'numeric',
    });
    if (trip.start_date != null && trip.end_date != null) return `${date(trip.start_date)} — ${date(trip.end_date)}`;
    if (trip.start_date != null) return `${t('trips.startDate')} · ${date(trip.start_date)}`;
    if (trip.end_date != null) return `${t('trips.endDate')} · ${date(trip.end_date)}`;
    return t('trips.noDates');
  }

  async function toggle(id: string) {
    if (changing.current) return;
    changing.current = true;
    setBusy(true);
    try {
      const identity = captureWriteIdentity();
      assertWriteIdentity(identity);
      await onToggle(id);
    } catch (error) {
      notify(t('common.error'), error instanceof Error ? error.message : String(error));
    } finally {
      changing.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="tp-page tp-trips" aria-label={t('trips.title')}>
      <style>{tripStyles}</style>
      <div className="tp-content">
        <header className="tp-head">
          <h1>{t('trips.title')}</h1>
          <div className="tp-head-actions">
            {!!trips.length && <button className="tp-trip-new" onClick={() => router.push('/trip/new')} aria-label={t('trips.new')}>
              <Ionicons color="currentColor" name="add" size={21} />
              <span>{t('common.add')}</span>
            </button>}
            <ProfileButton />
          </div>
        </header>
        {!!trips.length && <HowItWorks topic="trip" />}
        {loading && !trips.length ? <p className="tp-trip-loading" role="status">{t('common.loading')}</p> :
          !trips.length ? (
            <div className="tp-trip-empty">
              <div className="tp-trip-empty-art"><TripArtwork seed="trippocket-first-journey" /></div>
              <div className="tp-trip-empty-copy">
                <span className="tp-trip-empty-mark" aria-hidden="true"><Ionicons color="currentColor" name="airplane-outline" size={23} /></span>
                <h2>{t('guide.tripEmpty')}</h2>
                <p>{t('guide.tripEmptyHint')}</p>
                <button className="tp-trip-primary" aria-label={t('trips.new')} onClick={() => router.push('/trip/new')}>
                  {t('trips.new')}<Ionicons color="currentColor" name="arrow-forward" size={17} />
                </button>
                <HowItWorks topic="trip" />
              </div>
            </div>
          ) : (
            <div className="tp-trip-list">
              {cards.map(({ trip, stats }) => {
                const selected = trip.id === active?.id;
                const hasBudget = stats.budget != null;
                const progress = stats.budget != null && stats.budget > 0 ? Math.min(1, stats.total / stats.budget) : null;
                return (
                  <article key={trip.id} className={`tp-trip-card${selected ? ' tp-trip-selected' : ''}`}>
                    <div className="tp-trip-cover">
                      <TripArtwork seed={trip.id} />
                      <div className="tp-trip-cover-top">
                        <span className="tp-trip-stamp" aria-hidden="true"><Ionicons color="currentColor" name="compass-outline" size={22} /></span>
                        {selected && <span className="tp-trip-badge"><i />{t('trips.active')}</span>}
                        <button className="tp-trip-edit" onClick={() => router.push(`/trip/${trip.id}`)}
                          aria-label={`${t('common.edit')}: ${trip.name}`}>
                          <Ionicons color="currentColor" name="create-outline" size={20} />
                        </button>
                      </div>
                      <div className="tp-trip-cover-title">
                        <h2>{trip.name}</h2>
                        <p><Ionicons color="currentColor" name="calendar-clear-outline" size={13} />{dateLabel(trip)}</p>
                      </div>
                    </div>
                    <div className="tp-trip-detail">
                      <div className="tp-trip-numbers" aria-busy={transactionsLoading}>
                        <div>
                          <span>{t('trips.spent')}</span>
                          <strong>{transactionsLoading ? '—' : `${stats.hasUnconverted ? '≥ ' : ''}${formatAmount(stats.total, stats.base)}`}</strong>
                        </div>
                        <div>
                          <span>{hasBudget ? t('trips.budget') : trip.base_currency}</span>
                          <strong className="tp-trip-budget">{hasBudget ? formatAmount(stats.budget!, stats.base) : t('trips.noBudget')}</strong>
                        </div>
                      </div>
                      {hasBudget && !transactionsLoading && <div className={`tp-trip-progress${stats.overBudget ? ' tp-trip-over' : ''}`}>
                        {progress != null && <div className="tp-trip-track"><i style={{ width: `${progress * 100}%` }} /></div>}
                        <div className="tp-trip-remaining">
                          <span>{t(stats.overBudget ? 'trips.overBudget' : 'trips.remaining')}</span>
                          <b>{stats.hasUnconverted ? (stats.overBudget ? '≥ ' : '≤ ') : ''}{formatAmount(Math.abs(stats.remaining!), stats.base)}</b>
                        </div>
                      </div>}
                      {stats.hasUnconverted && !transactionsLoading && <p className="tp-trip-rate-warning">
                        <Ionicons color="currentColor" name="information-circle-outline" size={16} />{t('analytics.ratesMissing')}
                      </p>}
                      {selected && !transactionsLoading && !stats.count &&
                        <p className="tp-trip-intro">{t('guide.firstMeal')}</p>}
                      <div className="tp-trip-actions">
                        <button className={`tp-trip-select${selected ? ' is-selected' : ''}`} disabled={busy}
                          aria-pressed={selected} onClick={() => void toggle(trip.id)}>
                          <Ionicons color="currentColor" name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={18} />
                          {t(selected ? 'trips.stopActive' : 'trips.choose')}
                        </button>
                        {selected && <button className="tp-trip-overview" aria-label={t('trips.openOverview')} onClick={() => router.push({ pathname: '/analytics', params: { tripId: trip.id } })}>
                          {t('trips.openOverview')}<Ionicons color="currentColor" name="arrow-forward" size={17} />
                        </button>}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
      </div>
    </section>
  );
}
