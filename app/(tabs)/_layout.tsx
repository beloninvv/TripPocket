import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useRef } from 'react';
import { Platform } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useTheme } from '../../src/theme/ThemeProvider';
import { JournalTarget, type SavedEntry } from '../../src/hooks/journalTarget';

const routes = [
  ['index', 'add', 'add-circle-outline'],
  ['expenses', 'expenses', 'list-outline'],
  ['analytics', 'analytics', 'bar-chart-outline'],
  ['trips', 'trips', 'airplane-outline'],
  ['funds', 'funds', 'wallet-outline'],
  ['settings', 'settings', 'settings-outline'],
] as const;

export default function TabsLayout() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const journalTarget = useRef<SavedEntry | null>(null);
  return <JournalTarget.Provider value={journalTarget}>
    <Tabs
      tabBar={Platform.OS === 'web' ? ({ state, descriptors, emitter, navigateToTab }) => (
        <div className="tp-dock-wrap">
          <div className="tp-dock" role="tablist">
            {state.routes.map((route, index) => {
              if (route.name === 'settings') return null;
              const selected = index === state.index;
              const { title, tabBarIcon } = descriptors[route.key].options;
              return (
                <button key={route.key} role="tab" aria-selected={selected} aria-label={title}
                  onClick={() => {
                    const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
                    if (!selected && !event.defaultPrevented) navigateToTab(route.key);
                  }}>
                  {tabBarIcon?.({ color: selected ? colors.primary : colors.textMuted, size: 23, focused: selected })}
                  {title}
                </button>
              );
            })}
          </div>
        </div>
      ) : undefined}
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textFaint,
        tabBarStyle: { backgroundColor: colors.background, borderTopColor: colors.border },
        tabBarLabelStyle: { fontSize: 12 },
      }}
    >
      {routes.map(([name, label, icon]) => (
        <Tabs.Screen key={name} name={name} options={{
          // Warm up the two most-used reports. Data is still read only on focus.
          lazy: Platform.OS !== 'web' || (name !== 'analytics' && name !== 'expenses'),
          title: t(`tabs.${label}`),
          tabBarIcon: ({ color, size }) => <Ionicons name={name === 'analytics' && Platform.OS !== 'web'
            ? 'pie-chart-outline' : icon} color={color as string} size={size} />,
        }} />
      ))}
    </Tabs>
  </JournalTarget.Provider>;
}
