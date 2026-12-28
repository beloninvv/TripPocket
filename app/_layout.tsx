import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import '../src/i18n';
import { WalletStyles } from '../src/components/WalletUI';
import { WebPilotStatus } from '../src/components/WebPilotStatus';
import { ToastHost } from '../src/components/ToastHost';
import { DatabaseProvider } from '../src/providers/DatabaseProvider';
import { WebAccountGate } from '../src/providers/auth/WebAccountGate';
import { ThemeProvider, useTheme } from '../src/theme/ThemeProvider';

function ThemedApp() {
  const { colors, isDark } = useTheme();
  return (
    <WebPilotStatus>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      {Platform.OS === 'web' && <WalletStyles />}
      <ToastHost />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="trip/new" options={{ presentation: 'modal' }} />
        <Stack.Screen name="trip/[id]" options={{ presentation: 'modal' }} />
        <Stack.Screen name="fund/[id]" options={{ presentation: 'modal' }} />
        <Stack.Screen name="fund/edit" options={{ presentation: 'modal' }} />
        <Stack.Screen name="fund/entry" options={{ presentation: 'modal' }} />
        <Stack.Screen name="transaction/[id]" options={{ presentation: 'modal' }} />
        <Stack.Screen name="categories" options={{ presentation: 'modal' }} />
        <Stack.Screen name="templates" options={{ presentation: 'modal' }} />
        <Stack.Screen name="converter" options={{ presentation: 'modal' }} />
        <Stack.Screen name="rates" options={{ presentation: 'modal' }} />
        <Stack.Screen name="conflicts" options={{ presentation: 'modal' }} />
      </Stack>
    </WebPilotStatus>
  );
}

function NativeApp() {
  return (
    <DatabaseProvider>
      <ThemeProvider>
        <ThemedApp />
      </ThemeProvider>
    </DatabaseProvider>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        {Platform.OS === 'web' ? (
          // Private screens and repositories only mount after /api/me, the
          // owner-bound SQLite file and bootstrap have succeeded.
          <WebAccountGate>
            <ThemedApp />
          </WebAccountGate>
        ) : (
          <NativeApp />
        )}
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
