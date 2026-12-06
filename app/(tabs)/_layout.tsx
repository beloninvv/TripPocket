import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Platform, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';

import { fontSize } from '../../src/theme';
import { useTheme } from '../../src/theme/ThemeProvider';

export default function TabsLayout() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  // Six tabs do not fit with readable labels on the narrowest phones. Keep the
  // icon targets and accessible tab names, and hide only the visible text.
  const compactWeb = Platform.OS === 'web' && width < 360;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarShowLabel: !compactWeb,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textFaint,
        tabBarStyle: {
          backgroundColor: colors.background,
          borderTopColor: colors.border,
          // The browser has no safe-area inset, so the default bar clips the
          // label under the viewport edge at 320–430px.
          ...(Platform.OS === 'web'
            ? {
                height: compactWeb ? 58 : 68,
                paddingTop: 6,
                paddingBottom: compactWeb ? 6 : 8,
              }
            : null),
        },
        tabBarItemStyle: Platform.OS === 'web' ? { paddingHorizontal: 0 } : undefined,
        tabBarLabelStyle: {
          fontSize: Platform.OS === 'web' ? 10 : fontSize.xs,
          // react-native-web measures the label line box tightly and clips
          // glyphs; an explicit line height keeps the full text visible.
          ...(Platform.OS === 'web' ? { lineHeight: 13, letterSpacing: -0.25 } : null),
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t('tabs.add'),
          // The visible label is hidden below 360px on web; keep the tab
          // announced to screen readers in that case.
          tabBarAccessibilityLabel: t('tabs.add'),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="add-circle-outline" color={color as string} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="expenses"
        options={{
          title: t('tabs.expenses'),
          // The visible label is hidden below 360px on web; keep the tab
          // announced to screen readers in that case.
          tabBarAccessibilityLabel: t('tabs.expenses'),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="list-outline" color={color as string} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="analytics"
        options={{
          title: t('tabs.analytics'),
          // The visible label is hidden below 360px on web; keep the tab
          // announced to screen readers in that case.
          tabBarAccessibilityLabel: t('tabs.analytics'),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="pie-chart-outline" color={color as string} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="trips"
        options={{
          title: t('tabs.trips'),
          // The visible label is hidden below 360px on web; keep the tab
          // announced to screen readers in that case.
          tabBarAccessibilityLabel: t('tabs.trips'),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="airplane-outline" color={color as string} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="funds"
        options={{
          title: t('tabs.funds'),
          // The visible label is hidden below 360px on web; keep the tab
          // announced to screen readers in that case.
          tabBarAccessibilityLabel: t('tabs.funds'),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="wallet-outline" color={color as string} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: t('tabs.settings'),
          // The visible label is hidden below 360px on web; keep the tab
          // announced to screen readers in that case.
          tabBarAccessibilityLabel: t('tabs.settings'),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="settings-outline" color={color as string} size={size} />
          ),
        }}
      />
    </Tabs>
  );
}
