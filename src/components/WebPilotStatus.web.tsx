import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { browserWorkers } from '../lib/browserWorkers';
import {
  checkInstalledUpdate, offersUpdate, watchController, watchUpdates, type ProfileUpdate, type UpdateState,
} from '../lib/pwaUpdates';
import { useAccount } from '../providers/auth/context';
import { usagePlatform } from '../services/usage';
import { fontSize, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type OfflineStatus = 'loading' | 'slow' | 'ready' | 'unsupported' | 'error' | 'reopen' | 'development';
type Updates = ReturnType<typeof watchUpdates>;
const OfflineContext = createContext<{
  status: OfflineStatus; retry: () => void; holds?: Set<symbol>; update?: ProfileUpdate;
}>({
  status: 'loading', retry: () => {},
});

export function checkWebUpdate() {
  const workers = browserWorkers();
  if (!__DEV__ && workers) void checkInstalledUpdate(workers);
}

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

function watchOffline(report: (status: OfflineStatus) => void, updates: Updates | undefined) {
  const workers = browserWorkers();
  if (!workers || !updates) {
    report('unsupported');
    return;
  }
  const build = document.querySelector<HTMLMetaElement>('meta[name="trippocket-build"]')?.content;
  let disposed = false;
  let installing: ServiceWorker | null = null;
  let timer: ReturnType<typeof setTimeout>;
  const clear = () => {
    clearTimeout(timer);
    installing?.removeEventListener('statechange', checkInstallation);
  };
  const finish = (status: OfflineStatus) => {
    clear();
    report(status);
  };
  function checkInstallation() {
    if (installing?.state === 'redundant' && !workers?.controller) finish('error');
  }

  report('loading');
  // A slow first install can take longer than 45s. Keep listening even after
  // showing the retry option so a late clients.claim() fixes the status itself.
  timer = setTimeout(() => report('slow'), 45000);
  const controller = watchController(workers, build, updates, finish);
  if (!workers.controller) void (async () => {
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
  return {
    check: controller.check,
    dispose() {
      disposed = true;
      clear();
      controller.dispose();
    },
  };
}

// Install immediately after login, but only display status in the profile.
export function WebPilotStatus({ children, locked }: { children: ReactNode; locked: boolean }) {
  const updates = useRef<Updates | undefined>(undefined);
  const offline = useRef<ReturnType<typeof watchOffline>>(undefined);
  const [initialLock] = useState(locked);
  const [state, report] = useState<UpdateState>('idle');
  const readStatus = useAccount()?.refreshStatus;
  const [holds] = useState(() => new Set<symbol>());
  const [status, setStatus] = useState<OfflineStatus>(__DEV__ ? 'development' : 'loading');
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(n => n + 1), []);

  // The watcher survives PIN transitions and offline retries. Recreating it
  // on a relock would mistake an existing session for an untouched launch.
  useLayoutEffect(() => {
    const workers = browserWorkers();
    if (__DEV__ || !workers || !readStatus) return;
    const watcher = watchUpdates(workers, holds, readStatus, report, initialLock);
    updates.current = watcher;
    return () => {
      watcher.dispose();
      updates.current = undefined;
    };
  }, [holds, initialLock, readStatus]);
  useLayoutEffect(() => { updates.current?.setLocked(locked); }, [locked]);
  useEffect(() => {
    if (__DEV__ || !readStatus) return;
    offline.current = watchOffline(setStatus, updates.current);
    return () => {
      offline.current?.dispose();
      offline.current = undefined;
    };
  }, [attempt, readStatus]);
  useEffect(() => {
    if (!locked && status === 'ready') {
      // Best effort only. Browser policy can decline persistent storage.
      try { void navigator.storage?.persist?.().catch(() => {}); } catch { /* restricted browser */ }
    }
    if (browserWorkers()?.controller || (status !== 'error' && status !== 'slow')) return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [locked, status, retry]);

  const update = !__DEV__ && status !== 'unsupported' && browserWorkers()?.controller ? {
    state,
    ready: offersUpdate(state),
    checkNow: () => updates.current?.checkNow(offline.current?.check() ?? Promise.resolve(false)),
    updateNow: () => updates.current?.updateNow(),
  } : undefined;
  return <OfflineContext.Provider value={{ status, retry, holds, update }}>{children}</OfflineContext.Provider>;
}

export function usePilotUpdate() {
  return useContext(OfflineContext).update;
}

export function OfflineDetails() {
  const { status, retry, update } = useContext(OfflineContext);
  const pending = useAccount()?.status?.pendingCount ?? 0;
  const { colors } = useTheme();
  const { t } = useTranslation();
  if (status === 'reopen' && (update?.ready || update?.state === 'reopen')) return null;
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
