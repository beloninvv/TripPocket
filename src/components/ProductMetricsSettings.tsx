import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';
import { useProductActivity } from '../providers/auth/MetricsProvider';
import type { ProductActivity } from '../services/productActivity';
import { useTheme } from '../theme/ThemeProvider';

export function ProductMetricsSettings() {
  const metrics = useProductActivity();
  return metrics ? <StatisticsRow metrics={metrics} /> : null;
}

function StatisticsRow({ metrics }: { metrics: ProductActivity }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const state = useSyncExternalStore(metrics.subscribe, metrics.snapshot, metrics.snapshot);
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
        <Text testID="metrics-privacy" style={{ fontSize: 15, color: colors.textMuted, lineHeight: 21 }}>{t('metrics.privacy')}</Text>
      </View>}
    </View>
  );
}
