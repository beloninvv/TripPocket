import { Ionicons } from '@expo/vector-icons';
import { useMemo } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { CategoryRow } from '../db/types';
import { categoryLabel } from '../lib/category';
import { Colors, fontSize, fontWeight, radius, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type Props = {
  categories: CategoryRow[];
  value: string | null;
  onChange: (id: string) => void;
};

export function CategoryPicker({ categories, value, onChange }: Props) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={styles.wrap}>
      {categories.map((c) => {
        const active = c.id === value;
        return (
          <Pressable
            key={c.id}
            accessibilityRole={Platform.OS === 'web' ? 'button' : undefined}
            accessibilityState={Platform.OS === 'web' ? { selected: active } : undefined}
            onPress={() => onChange(c.id)}
            style={[styles.chip, active && styles.chipActive]}
          >
            {c.icon ? (
              <Ionicons
                name={c.icon as keyof typeof Ionicons.glyphMap}
                size={16}
                color={active ? colors.primary : colors.textMuted}
              />
            ) : null}
            <Text style={[styles.text, active && styles.textActive]}>
              {categoryLabel(c, t)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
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
  text: {
    ...(Platform.OS === 'web' ? { flexShrink: 1 } : {}),
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    color: colors.text,
  },
  textActive: { color: colors.primary, fontWeight: fontWeight.semibold },
});
