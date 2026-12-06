import { useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { Colors, fontSize, fontWeight, radius, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { TOAST_EVENT, type ToastDetail } from './feedback';

/**
 * Small in-app toast used on web. It is mounted once at the app root and
 * announced to screen readers. Native flows keep using the system alert.
 */
export function ToastHost() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [toast, setToast] = useState<ToastDetail | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onToast = (event: Event) => {
      const detail = (event as CustomEvent<ToastDetail>).detail;
      if (!detail?.title) return;
      setToast(detail);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setToast(null), 4200);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      if (timer) clearTimeout(timer);
    };
  }, []);

  if (Platform.OS !== 'web' || !toast) return null;

  return (
    <View style={styles.wrap} pointerEvents="none">
      <View
        style={styles.toast}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        <Text style={styles.title}>{toast.title}</Text>
        {toast.message ? <Text style={styles.message}>{toast.message}</Text> : null}
      </View>
    </View>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    wrap: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 96,
      alignItems: 'center',
      paddingHorizontal: spacing.lg,
      zIndex: 1000,
    },
    toast: {
      maxWidth: 480,
      width: '100%',
      backgroundColor: colors.text,
      borderRadius: radius.md,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      shadowColor: '#000',
      shadowOpacity: 0.22,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 8,
    },
    title: {
      color: colors.background,
      fontSize: fontSize.sm,
      fontWeight: fontWeight.semibold,
    },
    message: {
      color: colors.background,
      opacity: 0.82,
      fontSize: fontSize.xs,
      marginTop: 2,
    },
  });
