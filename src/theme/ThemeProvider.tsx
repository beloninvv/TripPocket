import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { Platform, useColorScheme } from 'react-native';

import { Colors, darkColors, lightColors } from './index';
import { getSetting, setSetting } from '../repositories/settingsRepo';
import {
  assertWriteIdentity,
  captureWriteIdentity,
} from '../services/accountGuard';

const webLight: Colors = {
  ...lightColors, background: '#FBFAF8', surface: '#F6F4F7', surfaceAlt: '#EFEDF2',
  border: '#E4E0E8', text: '#1F1D29', textMuted: '#656371', textFaint: '#767180',
  primary: '#674AB1', primaryMuted: '#EBE5F8', success: '#146A4E',
};

const webDark: Colors = {
  ...darkColors, background: '#16171E', surface: '#20212B', surfaceAlt: '#24252F',
  border: '#343540', text: '#F4F3FA', textMuted: '#AAAAB8', textFaint: '#9695A5',
  primary: '#C5B5FF', primaryMuted: '#352F49', onPrimary: '#201E2C', success: '#99DFBF',
};

export type ThemeMode = 'system' | 'light' | 'dark';

type ThemeContextValue = {
  colors: Colors;
  mode: ThemeMode;
  isDark: boolean;
  setMode: (mode: ThemeMode) => void;
};

const ThemeContext = createContext<ThemeContextValue>({
  colors: lightColors,
  mode: 'system',
  isDark: false,
  setMode: () => {},
});

export function useTheme() {
  return useContext(ThemeContext);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>('system');

  useEffect(() => {
    getSetting('theme').then((saved) => {
      if (saved === 'light' || saved === 'dark' || saved === 'system') {
        setModeState(saved);
      }
    });
  }, []);

  function setMode(next: ThemeMode) {
    setModeState(next);
    // A preference write must not land in the next account after a switch.
    const identity = captureWriteIdentity();
    try {
      assertWriteIdentity(identity);
    } catch {
      return;
    }
    setSetting('theme', next).catch(() => {});
  }

  const isDark = mode === 'system' ? system === 'dark' : mode === 'dark';
  const colors = Platform.OS === 'web'
    ? (isDark ? webDark : webLight)
    : (isDark ? darkColors : lightColors);

  const value = useMemo(
    () => ({ colors, mode, isDark, setMode }),
    [colors, mode, isDark]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
