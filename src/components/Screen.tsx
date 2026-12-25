import { ReactNode, useMemo } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Colors, fontSize, fontWeight, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type Props = {
  title?: string;
  children?: ReactNode;
};

/** Базовая обёртка экрана: safe-area, фон, опциональный заголовок. */
export function Screen({ title, children }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <SafeAreaView style={styles.safe} edges={Platform.OS === 'web' ? [] : ['top']}>
      {title ? <Text accessibilityRole={Platform.OS === 'web' ? 'header' : undefined} style={styles.title}>{title}</Text> : null}
      <View style={styles.body}>{children}</View>
    </SafeAreaView>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.background,
  },
  title: {
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
    color: colors.text,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    ...(Platform.OS === 'web' ? { width: '100%' as const, maxWidth: 560, alignSelf: 'center' as const, fontSize: 28, fontWeight: '600' as const, letterSpacing: -1, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 14 } : {}),
  },
  body: {
    flex: 1,
    ...(Platform.OS === 'web' ? { width: '100%' as const, maxWidth: 560, alignSelf: 'center' as const, minHeight: 0 } : {}),
  },
});
