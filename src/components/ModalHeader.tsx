import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useMemo } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { Colors, fontSize, fontWeight, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type Props = {
  title: string;
  onClose: () => void;
};

export function ModalHeader({ title, onClose }: Props) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={styles.header}>
      <Text accessibilityRole={Platform.OS === 'web' ? 'header' : undefined} style={styles.title}>{title}</Text>
      <Pressable onPress={onClose} hitSlop={12} style={styles.close}
        accessibilityRole={Platform.OS === 'web' ? 'button' : undefined}
        accessibilityLabel={Platform.OS === 'web' ? t('common.cancel') : undefined}>
        <Ionicons name="close" size={24} color={Platform.OS === 'web' ? colors.primary : colors.textMuted} />
      </Pressable>
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    ...(Platform.OS === 'web' ? { width: '100%' as const, maxWidth: 560, alignSelf: 'center' as const, minHeight: 76, gap: 12, paddingHorizontal: 20, paddingTop: 16 } : {}),
  },
  title: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.bold,
    color: colors.text,
    ...(Platform.OS === 'web' ? { fontSize: 27, fontWeight: '600' as const, letterSpacing: -1, flex: 1 } : {}),
  },
  close: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    ...(Platform.OS === 'web' ? { width: 40, height: 40, borderRadius: 22, backgroundColor: colors.surfaceAlt } : {}),
  },
});
