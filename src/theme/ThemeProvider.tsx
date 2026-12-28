import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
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

export const webLight: Colors = {
  ...lightColors, background: '#F2F4FA', surface: '#FFFFFF', surfaceAlt: '#E6EBF4',
  border: '#DDE2EB', text: '#121926', textMuted: '#576378', textFaint: '#636E81',
  primary: '#0966DE', primaryMuted: '#E0EDFF', success: '#007653',
};

export const webDark: Colors = {
  ...darkColors, background: '#08090B', surface: '#1C1D21', surfaceAlt: '#282B31',
  border: '#34373F', text: '#F7F8FF', textMuted: '#B6BDCC', textFaint: '#A0A8B6',
  primary: '#62ABFF', primaryMuted: '#172E50', onPrimary: '#031632', success: '#81DFB7',
};

export type ThemeMode = 'system' | 'light' | 'dark';

type ThemeContextValue = {
  colors: Colors;
  mode: ThemeMode;
  isDark: boolean;
  setMode: (mode: ThemeMode) => void;
  /** Reflect a value already committed by sync without queuing a new edit. */
  applyStoredMode: (mode: ThemeMode) => void;
};

const ThemeContext = createContext<ThemeContextValue>({
  colors: lightColors,
  mode: 'system',
  isDark: false,
  setMode: () => {},
  applyStoredMode: () => {},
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

  // The PIN screen and the wallet share this provider. Safari samples the
  // document background, while other browsers read a matching theme-color.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const root = document.documentElement;
    const tags = Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
    const originals = tags.map(tag => tag.content);
    root.style.setProperty('--page-bg', colors.background);
    root.style.colorScheme = isDark ? 'dark' : 'light';
    for (const tag of tags) tag.content = colors.background;
    return () => {
      root.style.removeProperty('--page-bg');
      root.style.removeProperty('color-scheme');
      tags.forEach((tag, index) => { tag.content = originals[index]; });
    };
  }, [colors.background, isDark]);

  const value = useMemo(
    () => ({ colors, mode, isDark, setMode, applyStoredMode: setModeState }),
    [colors, mode, isDark]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
