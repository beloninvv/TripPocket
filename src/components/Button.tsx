import { useMemo } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, ViewStyle } from 'react-native';

import { Colors, fontSize, fontWeight, radius, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type Props = {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  loading?: boolean;
  style?: ViewStyle;
};

export function Button({
  title,
  onPress,
  variant = 'primary',
  disabled,
  loading,
  style,
}: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const isDisabled = disabled || loading;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole={Platform.OS === 'web' ? 'button' : undefined}
      accessibilityLabel={Platform.OS === 'web' ? title : undefined}
      accessibilityState={Platform.OS === 'web' ? { disabled: !!isDisabled, busy: !!loading } : undefined}
      disabled={isDisabled}
      style={({ pressed }) => [
        styles.base,
        variant === 'primary' && styles.primary,
        variant === 'secondary' && styles.secondary,
        variant === 'danger' && styles.danger,
        isDisabled && styles.disabled,
        pressed && !isDisabled && styles.pressed,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={variant === 'secondary' ? colors.text : colors.onPrimary} />
      ) : (
        <Text
          style={[
            styles.text,
            variant === 'secondary' && styles.textSecondary,
            variant === 'danger' && Platform.OS === 'web' && { color: colors.danger },
          ]}
        >
          {title}
        </Text>
      )}
    </Pressable>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  base: {
    ...(Platform.OS === 'web' ? { minHeight: 52 } : { height: 52 }),
    borderRadius: Platform.OS === 'web' ? radius.pill : radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    ...(Platform.OS === 'web' ? { paddingVertical: spacing.md } : {}),
  },
  primary: { backgroundColor: colors.primary },
  secondary: {
    backgroundColor: Platform.OS === 'web' ? colors.surfaceAlt : colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  danger: { backgroundColor: Platform.OS === 'web' ? colors.surface : colors.danger },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.85 },
  text: {
    color: colors.onPrimary,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  textSecondary: { color: colors.text },
});
