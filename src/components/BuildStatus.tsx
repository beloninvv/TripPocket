import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { fontSize, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { withDeadline } from '../lib/requestDeadline';
import { OfflineDetails, useUpdateWorkers } from './WebPilotStatus';

type UpdateState = 'idle' | 'checking' | 'current' | 'downloading' | 'waiting' | 'failed';

/** The displayed build belongs to this document, even while a worker is waiting. */
export function BuildStatus() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [status, setStatus] = useState<UpdateState>('idle');
  const [attempt, setAttempt] = useState(0);
  const build = typeof document === 'undefined' ? null :
    document.querySelector<HTMLMetaElement>('meta[name="trippocket-build"]')?.content;
  const workers = useUpdateWorkers();
  useEffect(() => {
    if (!build || !workers) return;
    let active = true;
    let registration: ServiceWorkerRegistration | undefined;
    let worker: ServiceWorker | null = null;
    const observe = () => {
      if (!active || !registration) return;
      const failed = worker?.state === 'redundant';
      worker?.removeEventListener('statechange', observe);
      worker = registration.installing;
      worker?.addEventListener('statechange', observe);
      if (registration.waiting) setStatus('waiting');
      else if (worker) setStatus('downloading');
      else setStatus(failed ? 'failed' : attempt ? 'current' : 'idle');
    };
    if (attempt) setStatus('checking');
    void withDeadline(async (signal) => {
      registration = await workers.ready;
      if (!active || signal.aborted) return;
      registration.addEventListener('updatefound', observe);
      if (attempt && !registration.waiting) await registration.update();
      if (!signal.aborted) observe();
    }).catch(() => { if (active) setStatus('failed'); });
    return () => {
      active = false;
      registration?.removeEventListener('updatefound', observe);
      worker?.removeEventListener('statechange', observe);
    };
  }, [attempt, build, workers]);
  if (!build) return null;
  return (
    <View style={{ gap: spacing.xs }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }}>
        <Text style={{ color: colors.textMuted, fontSize: fontSize.xs }} testID="pwa-build">
          {t('account.build', { version: build.slice(0, 8) })}
        </Text>
        {workers && status !== 'waiting' && status !== 'downloading' && (
          <Pressable accessibilityRole="button" disabled={status === 'checking'} hitSlop={6}
            onPress={() => setAttempt((n) => n + 1)}>
            <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>{t('account.checkUpdate')}</Text>
          </Pressable>
        )}
      </View>
      {workers && status !== 'idle' && (
        <Text style={{ color: colors.textMuted, fontSize: fontSize.xs }} accessibilityLiveRegion="polite">
          {t(`account.update_${status}`)}
        </Text>
      )}
      <OfflineDetails />
    </View>
  );
}
