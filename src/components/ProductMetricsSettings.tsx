import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';
import { useProductActivity } from '../providers/auth/MetricsProvider';
import type { ProductActivity } from '../services/productActivity';
import { useTheme } from '../theme/ThemeProvider';

export function ProductMetricsSettings() {
  const metrics = useProductActivity();
  return metrics ? <ConsentRow metrics={metrics} /> : null;
}

function ConsentRow({ metrics }: { metrics: ProductActivity }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const state = useSyncExternalStore(metrics.subscribe, metrics.snapshot, metrics.snapshot);
  const enabled = state === 'on';
  const needRefresh = state === 'unavailable' || state === 'pending-off';

  return (
    <View style={{ borderTopColor: colors.border, borderTopWidth: 1 }}>
      <Pressable testID="metrics-details" accessibilityRole="button"
        accessibilityState={{ expanded: open }} onPress={() => setOpen(value => !value)}
        style={{ flexDirection: 'row', alignItems: 'center', minHeight: 54, gap: 12, paddingVertical: 8 }}>
        <Text style={{ color: colors.text, fontSize: 16, flex: 1 }}>{t('metrics.title')}</Text>
        <Text testID="metrics-state" accessibilityLiveRegion="polite"
          style={{ color: colors.primary, maxWidth: '46%', textAlign: 'right', fontSize: 15 }}>
          {t(`metrics.${state}`)} {open ? '−' : '+'}
        </Text>
      </Pressable>
      {open && <View style={{ paddingBottom: 8, gap: 10 }}>
        <Text style={{ fontSize: 16, color: colors.text, lineHeight: 22 }}>{t('metrics.explain')}</Text>
        <Text style={{ fontSize: 15, color: colors.textMuted, lineHeight: 21 }}>{t('metrics.privacy')}</Text>
        {needRefresh && <Text style={{ fontSize: 15, lineHeight: 21, color: colors.text }}>
          {t(state === 'pending-off' ? 'metrics.withdrawing' : 'metrics.network')}
        </Text>}
        {state !== 'loading' && <Pressable accessibilityRole="button" testID="metrics-action"
          onPress={() => needRefresh ? void metrics.refresh() : void metrics.setEnabled(!enabled)}
          style={{ alignItems: 'center', justifyContent: 'center', minHeight: 48, padding: 8,
            borderRadius: 16, backgroundColor: colors.surfaceAlt }}>
          <Text style={{ fontSize: 16, fontWeight: '600', textAlign: 'center', color: enabled ? colors.danger : colors.primary }}>
            {t(needRefresh ? 'metrics.retry' : enabled ? 'metrics.disable' : 'metrics.enable')}
          </Text>
        </Pressable>}
      </View>}
    </View>
  );
}
