import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { usePathname } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { fontSize, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type OfflineStatus = 'loading' | 'ready' | 'error' | 'development';

function checkOfflineCache(worker: ServiceWorker): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timeout = setTimeout(() => {
      channel.port1.close();
      resolve(false);
    }, 10000);
    channel.port1.onmessage = (event) => {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(event.data?.ready === true);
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
        const installingRegistration = await navigator.serviceWorker.register('/service-worker.js', { updateViaCache: 'none' });
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const registration = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise<never>((_, reject) => {
            const installing = installingRegistration.installing;
            if (!installing || installingRegistration.active) return;
            const check = () => {
              if (installing.state === 'redundant') reject(new Error('Offline installation failed'));
            };
            installing.addEventListener('statechange', check);
            check();
          }),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error('Offline installation timed out')), 45000);
          }),
        ]).finally(() => clearTimeout(timeout));
        const ready = registration.active && await checkOfflineCache(registration.active);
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
