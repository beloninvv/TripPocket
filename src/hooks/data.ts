import { useCallback, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useAccount } from '../providers/auth/context';
import { startOfDay } from '../lib/date';

import { listCategories } from '../repositories/categoriesRepo';
import { listSpheres } from '../repositories/spheresRepo';
import { getSetting } from '../repositories/settingsRepo';
import {
  loadTransactions,
  TransactionFilter,
  TransactionWithCategory,
} from '../repositories/transactionsRepo';
import { listTemplates } from '../repositories/templatesRepo';
import { getActiveTrip, listTrips } from '../repositories/tripsRepo';
import { getFund, listFundEntries, listFunds, listOwnDeposits } from '../repositories/fundsRepo';
import type {
  CategoryRow,
  FundEntryRow,
  FundRow,
  SphereRow,
  TemplateRow,
  TripRow,
} from '../db/types';

/** Перезагружает данные каждый раз, когда экран получает фокус. */
function useFocusLoader<T>(loader: () => Promise<T>, initial: T,
  { revision, enabled = true }: { revision?: string; enabled?: boolean } = {}) {
  const [result, setResult] = useState({ loader, data: initial });
  const [loading, setLoading] = useState(true);
  const request = useRef(0);
  const active = useRef<typeof loader | null>(null);

  const reload = useCallback(async () => {
    // A previous screen's async edit can finish after a new filter has loaded.
    if (active.current !== loader) return;
    const id = ++request.current;
    setLoading(true);
    try {
      const data = await loader();
      if (request.current === id) setResult({ loader, data });
    } finally {
      if (request.current === id) setLoading(false);
    }
  }, [loader]);

  useFocusEffect(
    useCallback(() => {
      if (!enabled) return;
      active.current = loader;
      reload();
      // A late query must not replace the month/filter selected since it began.
      return () => { active.current = null; request.current++; };
    }, [loader, reload, revision, enabled])
  );

  return { data: result.data, current: result.loader === loader, loading: enabled && loading, reload };
}

const getHome = async () => (await getSetting('base_currency')) || 'RUB';

export function useHomeCurrency() {
  const revision = useAccount()?.status?.cursor;
  return useFocusLoader(getHome, 'RUB', { revision }).data;
}

export function useActiveTrip() {
  const { data, loading, reload } = useFocusLoader<TripRow | null>(getActiveTrip, null);
  return { trip: data, loading, reload };
}

export function useTrips() {
  const { data, loading, reload } = useFocusLoader<TripRow[]>(listTrips, []);
  return { trips: data, loading, reload };
}

export function useCategories() {
  const { data, loading, reload } = useFocusLoader<CategoryRow[]>(
    useCallback(() => listCategories(), []),
    []
  );
  return { categories: data, loading, reload };
}

export function useSpheres() {
  const revision = useAccount()?.status?.cursor;
  const { data, loading, reload } = useFocusLoader<SphereRow[]>(listSpheres, [], { revision });
  return { spheres: data, loading, reload };
}

export function useTemplates(enabled = true) {
  const { data, loading, reload } = useFocusLoader<TemplateRow[]>(listTemplates, [], { enabled });
  return { templates: data, loading, reload };
}

/** The payment picker needs only fund names and currencies, not their history. */
export function usePaymentFunds(enabled: boolean) {
  const revision = useAccount()?.status?.cursor;
  const { data, reload } = useFocusLoader<FundRow[]>(listFunds, [], { enabled, revision });
  return { funds: data, reload };
}

/** Все копилки с записями — для списка. */
export function useFunds() {
  const cursor = useAccount()?.status?.cursor;
  const loader = useCallback(
    async () => ({ funds: await listFunds(), entries: await listFundEntries() }),
    [cursor]
  );
  const { data, loading, reload } = useFocusLoader<{
    funds: FundRow[];
    entries: FundEntryRow[];
  }>(loader, { funds: [], entries: [] });
  return { ...data, loading, reload };
}

/** Одна копилка с записями — для её экрана. */
export function useFund(id: string | undefined) {
  const cursor = useAccount()?.status?.cursor;
  const loader = useCallback(
    async () => ({
      fund: id ? await getFund(id) : null,
      entries: id ? await listFundEntries(id) : [],
    }),
    [id, cursor]
  );
  const { data, loading, reload } = useFocusLoader<{
    fund: FundRow | null;
    entries: FundEntryRow[];
  }>(loader, { fund: null, entries: [] });
  return { ...data, loading, reload };
}

export function useOwnDeposits(home: string) {
  const loader = useCallback(() => listOwnDeposits(home), [home]);
  const { data } = useFocusLoader<Pick<FundEntryRow, 'amount' | 'spent_at'>[]>(loader, []);
  return data;
}

/** A PWA tab can stay mounted over midnight, even across a change of year. */
export function useWalletDay() {
  const [today, setToday] = useState(() => startOfDay(Date.now()));
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'web') return;
    const refresh = () => setToday(startOfDay(Date.now()));
    refresh();
    document.addEventListener('visibilitychange', refresh);
    const timer = setInterval(refresh, 60_000);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      clearInterval(timer);
    };
  }, []));
  return Platform.OS === 'web' ? today : startOfDay(Date.now());
}

/** Publish amounts, deposits and their currency together, for the same range. */
export function useWalletReport(range?: { from: number; to: number }) {
  const revision = useAccount()?.status?.cursor;
  const loader = useCallback(async () => {
    const [home, ledger] = await Promise.all([getHome(), loadTransactions(range, true)]);
    const deposits = await listOwnDeposits(home, range);
    return { ...ledger, home, deposits };
  }, [range?.from, range?.to]);
  const { data, current, loading } = useFocusLoader(loader, null, { revision });
  return current && data ? { ...data, lastDate: loading ? undefined : data.lastDate } : null;
}

const emptyLedger = { transactions: [] as TransactionWithCategory[], unresolved: [] as FundEntryRow[], lastDate: null };

export function useTransactions(filter?: TransactionFilter, enabled = true) {
  const revision = useAccount()?.status?.cursor;
  const loader = useCallback(
    () => loadTransactions(filter, Platform.OS === 'web' && !!filter?.journal),
    [
      filter?.journal,
      filter?.type,
      filter?.sphereId,
      filter?.tripId,
      filter?.withTrip,
      filter?.categoryId,
      filter?.from,
      filter?.to,
    ]
  );
  const { data, current, loading, reload } = useFocusLoader(loader, emptyLedger, { revision, enabled });
  return { ...(enabled && current ? data : emptyLedger), loading: enabled && (loading || !current), reload };
}
