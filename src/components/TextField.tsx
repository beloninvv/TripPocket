import { useId, useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, TextInput, TextInputProps, View } from 'react-native';

import { Colors, fontSize, radius, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type Props = TextInputProps & {
  label?: string;
  error?: string;
};

export function TextField({ label, error, style, onFocus, onBlur, ...rest }: Props) {
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  const errorId = useId();
  const showError = !!error && !focused;
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={styles.wrap}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <TextInput
        {...(Platform.OS === 'web' && showError ? { 'aria-invalid': true, 'aria-describedby': errorId } : {})}
        placeholderTextColor={colors.textFaint}
        accessibilityLabel={Platform.OS === 'web' ? label : undefined}
        onFocus={(event) => { setFocused(true); onFocus?.(event); }}
        onBlur={(event) => { setFocused(false); onBlur?.(event); }}
        style={[styles.input, Platform.OS === 'web' && focused && { borderColor: colors.primary }, style]}
        {...rest}
      />
      {showError ? (
        <Text nativeID={errorId} accessibilityRole="alert" style={{ color: colors.danger, fontSize: fontSize.sm }}>{error}</Text>
      ) : null}
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  wrap: { gap: Platform.OS === 'web' ? spacing.sm : spacing.xs, ...(Platform.OS === 'web' ? { minWidth: 0 } : {}) },
  label: {
    fontSize: fontSize.sm,
    color: colors.textMuted,
    ...(Platform.OS === 'web' ? { fontSize: 13, fontWeight: '500' } : {}),
  },
  input: {
    height: 50,
    borderRadius: Platform.OS === 'web' ? 16 : radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    fontSize: fontSize.md,
    ...(Platform.OS === 'web' ? { outlineWidth: 0 } : {}),
    color: colors.text,
  },
});
