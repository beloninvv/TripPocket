import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { browserWorkers } from '../lib/browserWorkers';
import { watchUpdates } from '../lib/pwaUpdates';
import type { SyncStatus } from '../sync/types';
import { useAccount } from '../providers/auth/context';
import { usagePlatform } from '../services/usage';
import { fontSize, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type OfflineStatus = 'loading' | 'slow' | 'ready' | 'unsupported' | 'error' | 'reopen' | 'development';
const OfflineContext = createContext<{ status: OfflineStatus; retry: () => void; holds?: Set<symbol> }>({
  status: 'loading', retry: () => {},
});

/** Holds are scoped to this wallet, including its mounted but hidden tabs. */
export function useUpdateHold(blocked: boolean) {
  const { holds } = useContext(OfflineContext);
  useLayoutEffect(() => {
    if (!holds || !blocked) return;
    const token = Symbol();
    holds.add(token);
    return () => { holds.delete(token); };
  }, [blocked, holds]);
}

function watchOffline(report: (status: OfflineStatus) => void, holds: Set<symbol>,
  readStatus: () => Promise<SyncStatus | null>) {
  const workers = browserWorkers();
  if (!workers) {
    report('unsupported');
    return;
  }
  const build = document.querySelector<HTMLMetaElement>('meta[name="trippocket-build"]')?.content;
  const updates = watchUpdates(workers, holds, readStatus);
  let disposed = false;
  let installing: ServiceWorker | null = null;
  let port: MessagePort | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const clear = () => {
    clearTimeout(timer);
    port?.close();
    port = undefined;
    installing?.removeEventListener('statechange', checkInstallation);
  };
  const finish = (status: OfflineStatus) => {
    clear();
    report(status);
  };
  // Only the controller of this window can confirm its exact build. A
  // registration (or the next build waiting for other tabs) is not sufficient.
  const checkController = () => {
    clear();
    const worker = workers.controller;
    if (!worker || !build) return finish('error');
    report('loading');
    try {
      const channel = new MessageChannel();
      port = channel.port1;
      timer = setTimeout(() => finish('error'), 10000);
      port.onmessage = ({ data }) => {
        if (disposed || port !== channel.port1 || workers.controller !== worker) return;
        if (data?.version !== 'trippocket-pilot-' + build) {
          if (data?.ready === true && /^trippocket-pilot-[a-f0-9]{20}$/.test(data.version)) {
            updates.replacementReady(worker, data.version);
          }
          return finish('reopen');
        }
        if (data.ready === true) updates.currentReady(data.version);
        finish(data.ready === true ? 'ready' : 'error');
      };
      worker.postMessage({ type: 'OFFLINE_STATUS' }, [channel.port2]);
    } catch {
      finish('error');
    }
  };
  function checkInstallation() {
    if (installing?.state === 'redundant' && !workers?.controller) finish('error');
  }

  report('loading');
  workers.addEventListener('controllerchange', checkController);
  // A slow first install can take longer than 45s. Keep listening even after
  // showing the retry option so a late clients.claim() fixes the status itself.
  timer = setTimeout(() => report('slow'), 45000);
  if (workers.controller) checkController();
  void (async () => {
    try {
      const reg = await workers.register('/service-worker.js', { updateViaCache: 'none' });
      if (disposed || workers.controller) return;
      installing = reg.installing;
      installing?.addEventListener('statechange', checkInstallation);
      checkInstallation();
    } catch (error) {
      // An existing offline shell does not need a successful update request.
      if (disposed || workers.controller) return;
      const denied = error instanceof DOMException && ['SecurityError', 'NotAllowedError'].includes(error.name);
      finish(denied ? 'unsupported' : 'error');
    }
  })();
  return () => {
    disposed = true;
    updates.dispose();
    clear();
    workers.removeEventListener('controllerchange', checkController);
  };
}

// Install immediately after login, but only display status in the profile.
export function WebPilotStatus({ children }: { children: ReactNode }) {
  const readStatus = useAccount()?.refreshStatus;
  const [holds] = useState(() => new Set<symbol>());
  const [status, setStatus] = useState<OfflineStatus>(__DEV__ ? 'development' : 'loading');
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(n => n + 1), []);

  useEffect(() => {
    if (!__DEV__ && readStatus) return watchOffline(setStatus, holds, readStatus);
  }, [attempt, holds, readStatus]);
  useEffect(() => {
    if (status === 'ready') {
      // Best effort only. Browser policy can decline persistent storage.
      try { void navigator.storage?.persist?.().catch(() => {}); } catch { /* restricted browser */ }
    }
    if (status !== 'error' && status !== 'slow') return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [status, retry]);

  return <OfflineContext.Provider value={{ status, retry, holds }}>{children}</OfflineContext.Provider>;
}

export function useUpdateWorkers(): ServiceWorkerContainer | undefined {
  const { status } = useContext(OfflineContext);
  if (status === 'unsupported') return;
  // Keep the update action available even if an installed build lost a file.
  // A first install with no controller cannot check for updates yet.
  const workers = browserWorkers();
  return workers?.controller ? workers : undefined;
}

export function OfflineDetails() {
  const { status, retry } = useContext(OfflineContext);
  const pending = useAccount()?.status?.pendingCount ?? 0;
  const { colors } = useTheme();
  const { t } = useTranslation();
  const message = status === 'unsupported'
    ? t('webPilot.browser_' + usagePlatform(navigator.userAgent))
    : t('webPilot.' + status);
  return (
    <View testID="offline-details" style={{ gap: spacing.xs }}>
      <Text accessibilityLiveRegion="polite" style={{ color: colors.textMuted, fontSize: fontSize.sm }}>
        {message}
      </Text>
      {status === 'unsupported' && pending > 0 && (
        <Text style={{ color: colors.textMuted, fontSize: fontSize.sm }}>{t('webPilot.syncFirst')}</Text>
      )}
      {(status === 'error' || status === 'slow') && (
        <Pressable accessibilityRole="button" onPress={retry} style={{ alignSelf: 'flex-start', paddingVertical: spacing.sm }}>
          <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>{t('account.retry')}</Text>
        </Pressable>
      )}
    </View>
  );
}
