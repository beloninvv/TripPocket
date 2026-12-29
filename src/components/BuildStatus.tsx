import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { fontSize, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { OfflineDetails, usePilotUpdate } from './WebPilotStatus';

/** The displayed build belongs to this document, even while a worker is waiting. */
export function BuildStatus() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const update = usePilotUpdate();
  const build = typeof document === 'undefined' ? null :
    document.querySelector<HTMLMetaElement>('meta[name="trippocket-build"]')?.content;
  if (!build) return null;
  const status = update?.state ?? 'idle';
  const busy = status === 'checking' || status === 'applying';
  return (
    <View style={{ gap: spacing.xs }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }}>
        <Text style={{ color: colors.textMuted, fontSize: fontSize.xs }} testID="pwa-build">
          {t('account.build', { version: build.slice(0, 8) })}
        </Text>
        {update && status !== 'downloading' && status !== 'reopen' && (
          <Pressable accessibilityRole="button" disabled={busy} accessibilityState={{ busy, disabled: busy }} hitSlop={6}
            testID={update.ready ? 'pwa-update-now' : 'pwa-check-update'}
            style={{ minHeight: 44, justifyContent: 'center' }}
            onPress={update.ready ? update.updateNow : update.checkNow}>
            <Text style={{ color: busy ? colors.textMuted : colors.primary, fontSize: fontSize.sm }}>
              {t(update.ready ? 'account.updateNow' : 'account.checkUpdate')}
            </Text>
          </Pressable>
        )}
      </View>
      {update && status !== 'idle' && (
        <Text style={{ color: colors.textMuted, fontSize: fontSize.xs }} accessibilityLiveRegion="polite">
          {t(`account.update_${status}`)}
        </Text>
      )}
      <OfflineDetails />
    </View>
  );
}
