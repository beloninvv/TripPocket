import { Ionicons } from '@expo/vector-icons';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useFocusEffect } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ScrollView, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useTheme } from '../../theme/ThemeProvider';
import { fontSize, radius, spacing } from '../../theme';
import {
  changeDeviceKey, enablePin, hasDeviceKey, needsLock, PIN_RECOVERY, pinKey, remainingSeconds,
  unlockWithDeviceKey, verifyPin, type Enroll,
} from './devicePin';
import { deviceKeyAvailable, usableHost } from './deviceKey';
import { useUpdateHold, WebPilotStatus } from '../../components/WebPilotStatus';

type Lock = { owner: string; enabled: boolean; setEnabled: (enabled: boolean) => void; lock: () => void };
type Mode = 'unlock' | 'enable' | 'disable' | 'enroll' | 'revoke';
const LocalLock = createContext<Lock | null>(null);

function enrolled(owner: string): boolean {
  try { return hasDeviceKey(localStorage, owner); }
  catch { return false; }
}

function useDeviceSupport(enabled: boolean) {
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    if (enabled) void deviceKeyAvailable().then(value => { if (active) setAvailable(value); });
    else setAvailable(null);
    return () => { active = false; };
  }, [enabled]);
  return available;
}

function configured(owner: string): boolean {
  try { return localStorage.getItem(pinKey(owner)) !== null; }
  catch { return true; } // Never render private screens on an unreadable lock.
}

export function WalletLock({ owner, children }: { owner: string; children: ReactNode }) {
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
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
      setResume(n => n + 1);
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
  const compact = height < 490;
  const content = locked ? (
    // The PWA's normal safe-area shell is unmounted while the wallet is locked.
    // CSS env() takes effect during rotation, without waiting for a resize callback.
    <div style={{
      display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, backgroundColor: colors.background,
      padding: 'env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)',
    }}>
      <ScrollView testID="wallet-locked" contentContainerStyle={[styles.screen, compact && styles.compact]}
        keyboardShouldPersistTaps="handled">
        {!compact && <>
          <View style={[styles.seal, { backgroundColor: colors.primaryMuted }]}>
            <Ionicons name="lock-closed-outline" size={35} color={colors.primary} />
          </View>
          <Text style={[styles.brand, { color: colors.primary }]}>TripPocket</Text>
        </>}
        <PinForm key={resume} owner={owner} mode="unlock" onDone={() => {
          if (generation.current === attempt && !document.hidden) setLocked(false);
        }} />
      </ScrollView>
    </div>
  ) : (
    <LocalLock.Provider value={{ owner, enabled, setEnabled, lock: () => setLocked(true) }}>
      {children}
    </LocalLock.Provider>
  );
  return <WebPilotStatus locked={locked}>{content}</WebPilotStatus>;
}

export function PinSettings() {
  const lock = useContext(LocalLock);
  const { colors } = useTheme();
  const { t } = useTranslation();
  const [editing, setEditing] = useState<Mode | null>(null);
  useUpdateHold(editing !== null);
  const support = useDeviceSupport(!!lock?.enabled);
  useFocusEffect(useCallback(() => {
    if (typeof document === 'undefined') return;
    const reset = () => setEditing(null);
    const hide = () => { if (document.hidden) reset(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', reset);
    return () => {
      reset();
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', reset);
    };
  }, []));
  if (!lock) return null;
  const device = lock.enabled && enrolled(lock.owner);
  return (
    <View style={styles.group}>
      {editing ? <PinForm owner={lock.owner} mode={editing}
        onCancel={() => setEditing(null)} onDone={() => {
          if (editing === 'disable' || editing === 'enable') lock.setEnabled(editing === 'enable');
          setEditing(null);
        }} /> : (
        <>
          <Text style={[styles.hint, { color: colors.textMuted }]}>{t('pin.hint')}</Text>
          <View style={styles.row}>
            <Pressable accessibilityRole="button" onPress={() => setEditing(lock.enabled ? 'disable' : 'enable')}>
              <Text style={{ color: colors.primary }}>{t(lock.enabled ? 'pin.disable' : 'pin.enable')}</Text>
            </Pressable>
            {lock.enabled && <Pressable accessibilityRole="button" onPress={lock.lock}>
              <Text style={{ color: colors.primary }}>{t('pin.lock')}</Text>
            </Pressable>}
          </View>
          {lock.enabled && (device || support ? (
            <View style={[styles.device, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <Pressable accessibilityRole="button" testID="device-settings" style={styles.deviceAction}
                onPress={() => setEditing(device ? 'revoke' : 'enroll')}>
                <Ionicons name="scan-outline" size={23} color={colors.primary} />
                <Text style={{ color: colors.primary, fontWeight: '600', flexShrink: 1 }}>
                  {t(device ? 'pin.deviceDisable' : 'pin.deviceEnable')}
                </Text>
              </Pressable>
              <Text style={[styles.hint, { color: colors.textMuted }]}>
                {t(device && support === false ? 'pin.deviceUnavailable' : 'pin.deviceHint')}
              </Text>
            </View>
          ) : support === false && !usableHost(location) ? (
            <Text testID="device-needs-domain" style={[styles.hint, { color: colors.textMuted }]}>
              {t('pin.domain')}
            </Text>
          ) : null)}
        </>
      )}
    </View>
  );
}

function PinForm({ owner, mode, onDone, onCancel }: {
  owner: string; mode: Mode; onDone: () => void; onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [value, setValue] = useState('');
  const [first, setFirst] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [enroll, setEnroll] = useState<Enroll | null>(null);
  useUpdateHold(busy || !!value || !!first || !!enroll || !!error || seconds > 0);
  const canUnlock = mode === 'unlock' && enrolled(owner);
  const supported = useDeviceSupport(canUnlock);
  const lifecycle = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const changing = mode === 'enroll' || mode === 'revoke';
  const label = t(first ? 'pin.confirm' : mode === 'enable' ? 'pin.new' : changing ? 'pin.authorize' : 'pin.enter');
  const disabled = busy || seconds > 0 || value.length !== 4;

  useLayoutEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    const cancel = () => controller.abort();
    const visibility = () => { if (document.hidden) cancel(); };
    const storage = (e: StorageEvent) => { if (!e.key || e.key === pinKey(owner)) cancel(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', cancel);
    window.addEventListener('storage', storage);
    return () => {
      cancel();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', cancel);
      window.removeEventListener('storage', storage);
    };
  }, [owner]);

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
    const signal = lifecycle.current?.signal;
    if (disabled || submitting.current || !signal || signal.aborted || document.hidden) return;
    submitting.current = true;
    setError('');
    setValue('');
    setBusy(true);
    try {
      if (mode === 'enable') {
        if (!first) { setFirst(value); return; }
        setFirst('');
        if (first !== value) { setError('mismatch'); return; }
        await enablePin(localStorage, owner, value, signal);
      } else {
        const result = changing
          ? await changeDeviceKey(localStorage, owner, value, mode, signal)
          : await verifyPin(localStorage, owner, value, mode === 'disable', Date.now, signal);
        if (signal.aborted) return;
        if (typeof result === 'function') { setEnroll(() => result); return; }
        if (result === 'blocked') { setSeconds(remainingSeconds(localStorage, owner)); return; }
        if (result !== 'ok') { setError(result === 'wrong' ? 'wrong' : 'storage'); return; }
      }
      if (!signal.aborted) onDone();
    } catch { if (!signal.aborted) setError('storage'); }
    finally {
      submitting.current = false;
      setBusy(false);
      requestAnimationFrame(() => { if (!signal.aborted) input.current?.focus(); });
    }
  }

  async function confirmDevice() {
    const signal = lifecycle.current?.signal;
    if (!signal || signal.aborted || busy || submitting.current || document.hidden) return;
    submitting.current = true;
    setBusy(true);
    setValue('');
    setError('');
    try {
      if (enroll) await enroll(signal);
      else if (await unlockWithDeviceKey(localStorage, owner, signal) !== 'ok') {
        setError('deviceFallback');
        return;
      }
      if (!signal.aborted && !document.hidden) onDone();
    } catch {
      if (!signal.aborted) setError(enroll ? 'deviceSetupFailed' : 'deviceFallback');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function recover() {
    if (!window.confirm(t('pin.resetConfirm'))) return;
    try {
      sessionStorage.setItem(PIN_RECOVERY, owner);
      window.location.replace('/login/?reason=pin');
    } catch { setError('storage'); }
  }

  const cancel = (
    <Pressable accessibilityRole="button" disabled={busy} onPress={onCancel ?? recover}>
      <Text style={{ color: colors.primary, textAlign: 'center' }}>{t(onCancel ? 'common.cancel' : 'pin.forgot')}</Text>
    </Pressable>
  );
  if (enroll) return (
    <View style={styles.group}>
      <Text style={[styles.title, { color: colors.text }]}>{t('pin.deviceEnable')}</Text>
      <Text style={[styles.hint, { color: colors.textMuted }]}>{t('pin.deviceSetup')}</Text>
      <Pressable testID="create-device-key" accessibilityRole="button" disabled={busy}
        style={[styles.button, { backgroundColor: colors.primary }]} onPress={() => void confirmDevice()}>
        <Text style={{ color: colors.onPrimary, fontWeight: '600' }}>{t('pin.createKey')}</Text>
      </Pressable>
      {!!error && <Text accessibilityLiveRegion="polite" style={{ color: colors.danger }}>{t(`pin.${error}`)}</Text>}
      {cancel}
    </View>
  );

  return (
    <View style={styles.group}>
      {canUnlock && supported && (
        <Pressable accessibilityRole="button" testID="device-unlock" disabled={busy || seconds > 0}
          style={[styles.deviceAction, styles.deviceUnlock, { backgroundColor: colors.primaryMuted }]}
          onPress={() => void confirmDevice()}>
          <Ionicons name="scan-outline" size={24} color={colors.primary} />
          <Text style={{ color: colors.primary, fontWeight: '600', flexShrink: 1 }}>{t('pin.useDevice')}</Text>
        </Pressable>
      )}
      <Text style={[styles.title, { color: colors.text }, mode === 'unlock' && styles.unlockTitle]}>{label}</Text>
      {(mode === 'revoke' || (mode === 'disable' && enrolled(owner))) &&
        <Text style={[styles.hint, { color: colors.textMuted }]}>{t('pin.revokeHint')}</Text>}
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
          {t(mode === 'unlock' ? 'pin.unlock' : mode === 'disable' ? 'pin.disable' :
            mode === 'revoke' ? 'pin.deviceDisable' : first ? 'common.save' : 'pin.next')}
        </Text>
      </Pressable>
      {cancel}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  compact: { paddingVertical: 10 },
  seal: { width: 76, height: 76, borderRadius: 28, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  brand: { fontWeight: '600', letterSpacing: -0.5, fontSize: 18, marginBottom: spacing.xl },
  unlockTitle: { fontSize: 28, letterSpacing: -1, marginBottom: 8 },
  group: { width: '100%', maxWidth: 380, alignSelf: 'center', gap: spacing.md },
  device: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 14, gap: 6 },
  deviceAction: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  deviceUnlock: { justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 18 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg },
  title: { fontWeight: '600', fontSize: fontSize.lg, textAlign: 'center' },
  hint: { fontSize: fontSize.sm, lineHeight: 19 },
  input: { height: 62, paddingLeft: 14, borderWidth: 1, borderRadius: 18, fontSize: 26, textAlign: 'center', letterSpacing: 14 },
  button: { minHeight: 50, justifyContent: 'center', alignItems: 'center', borderRadius: radius.pill },
});
