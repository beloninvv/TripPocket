import { usePathname } from 'expo-router';
import { screenKind } from '../../services/usage';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getDb } from '../../db';
import { ProductActivity } from '../../services/productActivity';
import { metricsApi } from './authApi';
import { useAccount } from './context';

const Context = createContext<ProductActivity | null>(null);
export const useProductActivity = () => useContext(Context);

/** Mounted only behind the account gate and keyed by its owner/generation.
 * Metrics do not share the financial sync cursor or delay wallet startup. */
export function MetricsProvider({ owner, onError, children }: {
  owner: string; onError: (error: unknown) => void; children: ReactNode;
}) {
  const account = useAccount();
  const active = useRef(false);
  const [metrics] = useState(() => new ProductActivity(getDb(), metricsApi(owner, error => {
    if (active.current) onError(error);
  })));

  useEffect(() => {
    active.current = true;
    void metrics.start();
    const wake = () => {
      if (document.visibilityState !== 'hidden') void metrics.refresh();
    };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      active.current = false;
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
      metrics.stop();
    };
  }, [metrics]);

  const lastSync = account?.status?.lastSuccessAt;
  useEffect(() => { if (lastSync) metrics.retryPending(); }, [lastSync, metrics]);
  return <Context.Provider value={metrics}>{children}</Context.Provider>;
}

// Mounted inside the PIN gate. Only count actual screen transitions, never
// balance reloads, a sync tick or a private route containing a record ID.
export function MetricsNavigation() {
  const metrics = useProductActivity();
  return metrics ? <ScreenVisits metrics={metrics} /> : null;
}

function ScreenVisits({ metrics }: { metrics: ProductActivity }) {
  const path = usePathname();
  const state = useSyncExternalStore(metrics.subscribe, metrics.snapshot, metrics.snapshot);
  const last = useRef<string | null>(null);
  useEffect(() => {
    const visit = () => {
      if (state !== 'on' || document.hidden || last.current === path) return;
      last.current = path;
      const kind = screenKind(path);
      if (kind) void metrics.prepare(kind)?.();
    };
    visit();
    document.addEventListener('visibilitychange', visit);
    return () => document.removeEventListener('visibilitychange', visit);
  }, [metrics, path, state]);
  return null;
}
