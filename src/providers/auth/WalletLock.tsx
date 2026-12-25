import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTheme } from '../../theme/ThemeProvider';
import { fontSize, radius, spacing } from '../../theme';
import { enablePin, needsLock, PIN_RECOVERY, pinKey, remainingSeconds, verifyPin } from './devicePin';

type Lock = { owner: string; enabled: boolean; setEnabled: (enabled: boolean) => void; lock: () => void };
const LocalLock = createContext<Lock | null>(null);

function configured(owner: string): boolean {
  try { return localStorage.getItem(pinKey(owner)) !== null; }
  catch { return true; } // Never render private screens on an unreadable lock.
}

export function WalletLock({ owner, children }: { owner: string; children: ReactNode }) {
  const { colors } = useTheme();
  const [enabled, setEnabled] = useState(() => configured(owner));
  const [locked, setLocked] = useState(enabled);
  const [resume, setResume] = useState(0);
  const hiddenAt = useRef<number | null>(document.hidden ? Date.now() : null);
  const generation = useRef(0);

  useLayoutEffect(() => {
    const body = document.body;
    const original = body.style.opacity;
    const hide = () => {
      // Synchronous privacy cover, including modals outside the React root.
      body.style.opacity = '0';
      hiddenAt.current ??= Date.now();
      generation.current++;
    };
    const show = () => {
      if (document.hidden || hiddenAt.current === null) return;
      if (needsLock(hiddenAt.current, Date.now()) && configured(owner)) {
        setLocked(true);
      }
      hiddenAt.current = null;
      // Force a commit even if React batched pagehide and pageshow together.
      setResume((n) => n + 1);
    };
    const change = () => document.hidden ? hide() : show();
    const storage = (e: StorageEvent) => {
      if (e.key !== null && e.key !== pinKey(owner)) return;
      generation.current++;
      setEnabled(configured(owner));
      setLocked(true);
    };
    document.addEventListener('visibilitychange', change);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    window.addEventListener('storage', storage);
    change();
    return () => {
      document.removeEventListener('visibilitychange', change);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      window.removeEventListener('storage', storage);
      body.style.opacity = original;
    };
  }, [owner]);

  useLayoutEffect(() => {
    if (hiddenAt.current === null && !document.hidden) document.body.style.opacity = '';
  }, [resume, locked]);

  const attempt = generation.current;
  if (locked) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.background }]}>
        <Text style={[styles.brand, { color: colors.primary }]}>TripPocket</Text>
        <PinForm key={resume} owner={owner} mode="unlock" onDone={() => {
          if (generation.current === attempt && !document.hidden) setLocked(false);
        }} />
      </View>
    );
  }
  return (
    <LocalLock.Provider value={{ owner, enabled, setEnabled, lock: () => setLocked(true) }}>
      {children}
    </LocalLock.Provider>
  );
}

export function PinSettings() {
  const lock = useContext(LocalLock);
  const { colors } = useTheme();
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  if (!lock) return null;
  return (
    <View style={styles.group}>
      {editing ? <PinForm owner={lock.owner} mode={lock.enabled ? 'disable' : 'enable'}
        onCancel={() => setEditing(false)} onDone={() => {
          lock.setEnabled(!lock.enabled);
          setEditing(false);
        }} /> : (
        <>
          <Text style={[styles.hint, { color: colors.textMuted }]}>{t('pin.hint')}</Text>
          <View style={styles.row}>
            <Pressable accessibilityRole="button" onPress={() => setEditing(true)}>
              <Text style={{ color: colors.primary }}>{t(lock.enabled ? 'pin.disable' : 'pin.enable')}</Text>
            </Pressable>
            {lock.enabled && <Pressable accessibilityRole="button" onPress={lock.lock}>
              <Text style={{ color: colors.primary }}>{t('pin.lock')}</Text>
            </Pressable>}
          </View>
        </>
      )}
    </View>
  );
}

function PinForm({ owner, mode, onDone, onCancel }: {
  owner: string; mode: 'unlock' | 'enable' | 'disable'; onDone: () => void; onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [value, setValue] = useState('');
  const [first, setFirst] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [seconds, setSeconds] = useState(0);
  const submitting = useRef(false);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const label = t(first ? 'pin.confirm' : mode === 'enable' ? 'pin.new' : 'pin.enter');
  const disabled = busy || seconds > 0 || value.length !== 4;

  useEffect(() => {
    if (mode === 'enable') return;
    const tick = () => {
      try { setSeconds(remainingSeconds(localStorage, owner)); }
      catch { setError('storage'); }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [owner, mode]);

  async function submit() {
    if (disabled || submitting.current) return;
    submitting.current = true;
    setError('');
    setValue('');
    setBusy(true);
    try {
      if (mode === 'enable') {
        if (!first) { setFirst(value); return; }
        setFirst('');
        if (first !== value) { setError('mismatch'); return; }
        await enablePin(localStorage, owner, value);
      } else {
        const result = await verifyPin(localStorage, owner, value, mode === 'disable');
        if (result === 'blocked') { setSeconds(remainingSeconds(localStorage, owner)); return; }
        if (result !== 'ok') { setError(result === 'wrong' ? 'wrong' : 'storage'); return; }
      }
      onDone();
    } catch { setError('storage'); }
    finally {
      submitting.current = false;
      setBusy(false);
      requestAnimationFrame(() => input.current?.focus());
    }
  }

  function recover() {
    if (!window.confirm(t('pin.resetConfirm'))) return;
    try {
      sessionStorage.setItem(PIN_RECOVERY, owner);
      window.location.replace('/login/?reason=pin');
    } catch { setError('storage'); }
  }

  return (
    <View style={styles.group}>
      <Text style={[styles.title, { color: colors.text }]}>{label}</Text>
      <TextInput testID="device-pin" accessibilityLabel={label} ref={input} secureTextEntry
        autoComplete="off" keyboardType="number-pad" maxLength={4} value={value}
        editable={!busy && !seconds} onSubmitEditing={() => void submit()}
        onChangeText={(text) => setValue(text.replace(/[^0-9]/g, '').slice(0, 4))}
        style={[styles.input, { backgroundColor: colors.surface, borderColor: colors.border, color: colors.text }]} />
      {!!(error || seconds) && <Text accessibilityLiveRegion="polite" style={{ color: colors.danger }}>
        {seconds ? t('pin.wait', { seconds }) : t(`pin.${error}`)}
      </Text>}
      <Pressable accessibilityRole="button" testID="submit-pin" disabled={disabled}
        onPress={() => void submit()} style={[styles.button, { backgroundColor: colors.primary, opacity: disabled ? 0.5 : 1 }]}>
        <Text style={{ color: colors.onPrimary, fontWeight: '600' }}>
          {t(mode === 'unlock' ? 'pin.unlock' : mode === 'disable' ? 'pin.disable' : first ? 'common.save' : 'pin.next')}
        </Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={busy} onPress={onCancel ?? recover}>
        <Text style={{ color: colors.primary, textAlign: 'center' }}>{t(onCancel ? 'common.cancel' : 'pin.forgot')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  brand: { fontWeight: '700', fontSize: fontSize.xl, marginBottom: spacing.xl },
  group: { width: '100%', maxWidth: 380, gap: spacing.md },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg },
  title: { fontWeight: '600', fontSize: fontSize.lg, textAlign: 'center' },
  hint: { fontSize: fontSize.sm, lineHeight: 19 },
  input: { height: 56, borderWidth: 1, borderRadius: radius.md, fontSize: 24, textAlign: 'center', letterSpacing: 8 },
  button: { minHeight: 46, justifyContent: 'center', alignItems: 'center', borderRadius: radius.md },
});
