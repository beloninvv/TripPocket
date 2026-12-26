import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { usePathname } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { fontSize, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type OfflineStatus = 'loading' | 'ready' | 'error' | 'development';

// An activated worker with a full cache is not enough. This window must also
// be controlled, including on the very first launch of an installed PWA.
function waitForController(registration: ServiceWorkerRegistration): Promise<ServiceWorker> {
  return new Promise((resolve, reject) => {
    const workers = navigator.serviceWorker;
    const installing = registration.installing;
    const cleanup = () => {
      clearTimeout(timer);
      workers.removeEventListener('controllerchange', check);
      installing?.removeEventListener('statechange', check);
    };
    const check = () => {
      if (workers.controller) {
        cleanup();
        resolve(workers.controller);
      } else if (installing?.state === 'redundant' && !registration.active) {
        cleanup();
        reject(new Error('Offline installation failed'));
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Offline installation timed out'));
    }, 45000);
    workers.addEventListener('controllerchange', check);
    installing?.addEventListener('statechange', check);
    check();
  });
}

function checkOfflineCache(worker: ServiceWorker): Promise<boolean> {
  return new Promise((resolve) => {
    const build = document.querySelector<HTMLMetaElement>('meta[name="trippocket-build"]')?.content;
    const channel = new MessageChannel();
    const timeout = setTimeout(() => {
      channel.port1.close();
      resolve(false);
    }, 10000);
    channel.port1.onmessage = (event) => {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(worker === navigator.serviceWorker.controller && event.data?.ready === true &&
        !!build && event.data.version === `trippocket-pilot-${build}`);
    };
    worker.postMessage({ type: 'OFFLINE_STATUS' }, [channel.port2]);
  });
}

export function WebPilotStatus() {
  const { t } = useTranslation();
  const pathname = usePathname();
  const { colors } = useTheme();
  const [status, setStatus] = useState<OfflineStatus>(__DEV__ ? 'development' : 'loading');

  useEffect(() => {
    if (__DEV__) return;
    let cancelled = false;
    (async () => {
      try {
        if (!('serviceWorker' in navigator) || !window.isSecureContext) {
          throw new Error('Offline use requires HTTPS and service workers');
        }
        const registration = await navigator.serviceWorker.register('/service-worker.js', { updateViaCache: 'none' });
        const worker = await waitForController(registration);
        if (cancelled) return;
        const ready = await checkOfflineCache(worker);
        if (!cancelled) setStatus(ready ? 'ready' : 'error');
        // Best effort: browser policy can decline persistence. SQLite itself uses OPFS.
        navigator.storage?.persist?.().catch(() => {});
      } catch {
        if (!cancelled) setStatus('error');
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Keep the offline readiness message in settings. Failures stay visible everywhere.
  if (status !== 'error' && pathname !== '/settings') return null;
  return (
    <View style={[styles.banner, { backgroundColor: colors.primaryMuted }]}>
      {status !== 'ready' && <Text style={[styles.text, { color: colors.text }]}>{t('webPilot.label')}</Text>}
      <Text accessibilityLiveRegion="polite" style={[styles.text, { color: status === 'error' ? colors.danger : colors.textMuted }]}>
        {t(`webPilot.${status}`)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  text: { fontSize: fontSize.xs, textAlign: 'center' },
});
