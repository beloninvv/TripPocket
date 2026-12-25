import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useAccount } from '../providers/auth/context';

import { listCategories } from '../repositories/categoriesRepo';
import { listSpheres } from '../repositories/spheresRepo';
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
function useFocusLoader<T>(loader: () => Promise<T>, initial: T) {
  const [data, setData] = useState<T>(initial);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await loader());
    } finally {
      setLoading(false);
    }
  }, [loader]);

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  return { data, loading, reload };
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
  const { data, loading, reload } = useFocusLoader<SphereRow[]>(listSpheres, []);
  return { spheres: data, loading, reload };
}

export function useTemplates() {
  const { data, loading, reload } = useFocusLoader<TemplateRow[]>(listTemplates, []);
  return { templates: data, loading, reload };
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

export function useTransactions(filter?: TransactionFilter) {
  const loader = useCallback(
    () => loadTransactions(filter),
    [
      filter?.journal,
      filter?.type,
      filter?.sphereId,
      filter?.tripId,
      filter?.categoryId,
      filter?.from,
      filter?.to,
    ]
  );
  const { data, loading, reload } = useFocusLoader<{
    transactions: TransactionWithCategory[]; unresolved: FundEntryRow[];
  }>(loader, { transactions: [], unresolved: [] });
  return { ...data, loading, reload };
}
