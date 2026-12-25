import { useMemo } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text } from 'react-native';

import { CURRENCIES } from '../lib/currencies';
import { Colors, fontSize, fontWeight, radius, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type Props = {
  value: string;
  onChange: (code: string) => void;
};

export function CurrencyPicker({ value, onChange }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
    >
      {CURRENCIES.map((c) => {
        const active = c.code === value;
        return (
          <Pressable
            key={c.code}
            accessibilityRole={Platform.OS === 'web' ? 'button' : undefined}
            accessibilityLabel={Platform.OS === 'web' ? c.code : undefined}
            accessibilityState={Platform.OS === 'web' ? { selected: active } : undefined}
            onPress={() => onChange(c.code)}
            style={[styles.chip, active && styles.chipActive]}
          >
            <Text style={[styles.code, active && styles.textActive]}>{c.code}</Text>
            <Text style={[styles.symbol, active && styles.textActive]}>{c.symbol}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  row: { gap: spacing.sm, paddingVertical: spacing.xs },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: Platform.OS === 'web' ? colors.surfaceAlt : colors.surface,
    ...(Platform.OS === 'web' ? { minHeight: 40, maxWidth: '100%' as const } : {}),
    borderWidth: 1,
    borderColor: Platform.OS === 'web' ? 'transparent' : colors.border,
  },
  chipActive: {
    backgroundColor: colors.primaryMuted,
    borderColor: Platform.OS === 'web' ? colors.primaryMuted : colors.primary,
  },
  code: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
    color: colors.text,
  },
  symbol: {
    fontSize: fontSize.sm,
    color: colors.textMuted,
  },
  textActive: { color: colors.primary },
});
