import {
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';

import {
  SyncAccountMismatchError,
  type AccountSyncManager,
} from '../../sync/account';
import { AccountIdentityMismatchError, type AccountIdentity } from '../../sync/identity';
import { SyncLockBusyError, SyncLockUnsupportedError } from '../../sync/lock';
import { createAccountSyncManager } from '../../sync/expo';
import { SyncAuthError, SyncHttpError, SyncNetworkError } from '../../sync/transport';
import type {
  SyncConflictRecord,
  SyncConflictResolution,
  SyncStatus,
} from '../../sync/types';
import { MetricsNavigation, MetricsProvider } from './MetricsProvider';
import { WalletLock } from './WalletLock';
import { getSetting } from '../../repositories/settingsRepo';
import { installAccountWriteGuard } from '../../services/accountGuard';
import { LANGUAGES, Language, setLanguage } from '../../i18n';
import { Colors, darkColors, fontSize, fontWeight, lightColors, radius, spacing } from '../../theme';
import { ThemeProvider } from '../../theme/ThemeProvider';
import {
  AuthHttpError,
  AuthNetworkError,
  AuthUnavailableError,
  listSessions,
  revokeOtherSessions,
  revokeSession,
  signOut,
  fetchMe,
  isAccountMismatch,
} from './authApi';
import { AccountProvider, type AccountContextValue } from './context';
import {
  clearCachedAccount,
  readCachedAccount,
  writeCachedAccount,
} from './descriptor';
import type { AuthUser, CachedAccount, SessionInfo } from './types';

type GateState =
  | { kind: 'checking' }
  | {
      kind: 'ready';
      manager: AccountSyncManager;
      descriptor: CachedAccount;
      identity: AccountIdentity;
    }
  | { kind: 'locked'; reason: 'busy' | 'unsupported' }
  | { kind: 'error'; reason: 'network' | 'storage' | 'wrongOwner' | 'generic' }
  | { kind: 'suspended'; reason: 'auth' | 'accountChanged' | 'signedOut' };

function redirectToLogin(reason?: string): void {
  if (typeof window === 'undefined') return;
  const suffix = reason ? `?reason=${encodeURIComponent(reason)}` : '';
  window.location.replace(`/login/${suffix}`);
}

function isTransientAuthFailure(error: unknown): boolean {
  return (
    error instanceof AuthNetworkError ||
    (error instanceof AuthHttpError && error.status >= 500)
  );
}

function isUnauthorized(error: unknown): boolean {
  return (
    error instanceof SyncAuthError ||
    (error instanceof SyncHttpError && error.status === 401) ||
    (error instanceof AuthHttpError && error.status === 401)
  );
}

/**
 * Web-only account gate.
 *
 * It runs before any private screen or repository is rendered. With no legacy
 * pilot wallet on the web, the sequence is strict:
 *
 *   /api/me -> owner-bound SQLite file -> bootstrap -> account UI
 *
 * A cached, already-completed owner may open offline after a transient
 * network/5xx failure. A 401 or a different owner always goes back to the login
 * document and is never disguised as offline.
 */
export function WebAccountGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const scheme = useColorScheme();
  const colors = scheme === 'dark' ? darkColors : lightColors;
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const manager = useMemo(() => createAccountSyncManager(), []);
  const [state, setState] = useState<GateState>({ kind: 'checking' });
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const booting = useRef<Promise<void> | null>(null);
  const suspended = useRef(false);
  const loggingOut = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const suspend = useCallback(
    (reason: 'auth' | 'accountChanged') => {
      if (suspended.current) return;
      suspended.current = true;
      const current = manager.getCurrent();
      if (current) void current.stop().catch(() => {});
      // A confirmed 401 also revokes offline resume. Keep SQLite and pending
      // changes for the next successful sign-in by this owner.
      clearCachedAccount();
      setStatus(null);
      setState({ kind: 'suspended', reason });
      window.setTimeout(() => {
        redirectToLogin(reason === 'auth' ? 'expired' : 'account_changed');
      }, 900);
    },
    [manager]
  );

  const openAccount = useCallback(
    async (user: CachedAccount, resumePolicy: 'revalidate' | 'trusted_offline') => {
      if (suspended.current) return;
      const account = await manager.switchTo(user.ownerId, { resumePolicy });
      const language = await getSetting('language');
      if (language && LANGUAGES.includes(language as Language)) {
        setLanguage(language as Language);
      }
      if (suspended.current) {
        await account.stop().catch(() => {});
        return;
      }
      const descriptor: CachedAccount = {
        ownerId: user.ownerId,
        name: user.name,
        email: user.email,
      };
      if (resumePolicy === 'revalidate') {
        writeCachedAccount(descriptor);
      } else if (readCachedAccount()?.ownerId !== user.ownerId) {
        // Another tab signed out or switched users while SQLite was opening.
        await account.stop().catch(() => {});
        redirectToLogin('account_changed');
        return;
      }
      setState({ kind: 'ready', manager, descriptor, identity: account.identity });
      account.start();
    },
    [manager]
  );

  const boot = useCallback(async (): Promise<void> => {
    if (booting.current) return booting.current;
    suspended.current = false;
    setState({ kind: 'checking' });
    setStatus(null);

    const run = (async () => {
      let me: AuthUser | null = null;
      try {
        me = await fetchMe();
      } catch (error) {
        if (isTransientAuthFailure(error)) {
          const cached = readCachedAccount();
          if (cached) {
            try {
              await openAccount(cached, 'trusted_offline');
              return;
            } catch (openError) {
              if (isUnauthorized(openError)) {
                clearCachedAccount();
                redirectToLogin('expired');
                return;
              }
              if (openError instanceof SyncLockBusyError) {
                setState({ kind: 'locked', reason: 'busy' });
                return;
              }
              if (openError instanceof SyncLockUnsupportedError) {
                setState({ kind: 'locked', reason: 'unsupported' });
                return;
              }
              if (
                openError instanceof SyncAccountMismatchError ||
                openError instanceof AccountIdentityMismatchError
              ) {
                if (readCachedAccount()?.ownerId === cached.ownerId) clearCachedAccount();
                setState({ kind: 'error', reason: 'wrongOwner' });
                return;
              }
              setState({ kind: 'error', reason: 'storage' });
              return;
            }
          }
          setState({ kind: 'error', reason: 'network' });
          return;
        }
        setState({ kind: 'error', reason: 'generic' });
        return;
      }

      if (!me) {
        // No session: the login document is the only valid destination. Do not
        // mount the legacy pilot wallet or show cached personal data.
        clearCachedAccount();
        setState({ kind: 'checking' });
        redirectToLogin();
        return;
      }

      // Do not retain a previous owner's offline access if the new bootstrap fails.
      const previous = readCachedAccount();
      if (previous && previous.ownerId !== me.id) clearCachedAccount();
      try {
        await openAccount(
          { ownerId: me.id, name: me.name || me.email, email: me.email },
          'revalidate'
        );
      } catch (error) {
        if (isUnauthorized(error)) {
          clearCachedAccount();
          redirectToLogin('expired');
          return;
        }
        if (error instanceof SyncLockBusyError) {
          setState({ kind: 'locked', reason: 'busy' });
          return;
        }
        if (error instanceof SyncLockUnsupportedError) {
          setState({ kind: 'locked', reason: 'unsupported' });
          return;
        }
        if (
          error instanceof SyncAccountMismatchError ||
          error instanceof AccountIdentityMismatchError
        ) {
          if (readCachedAccount()?.ownerId === me.id) clearCachedAccount();
          setState({ kind: 'error', reason: 'wrongOwner' });
          return;
        }
        if (error instanceof SyncNetworkError) {
          setState({ kind: 'error', reason: 'network' });
          return;
        }
        if (error instanceof SyncHttpError && error.status >= 500) {
          setState({ kind: 'error', reason: 'network' });
          return;
        }
        setState({ kind: 'error', reason: 'storage' });
      }
    })();

    booting.current = run.finally(() => {
      booting.current = null;
    });
    return booting.current;
  }, [openAccount]);

  const refreshStatus = useCallback(async (): Promise<SyncStatus | null> => {
    if (suspended.current) return null;
    const account = manager.getCurrent();
    if (!account) return null;
    try {
      const next = await account.getStatus();
      if (suspended.current || manager.getCurrent() !== account) return null;
      setStatus(next);
      if (next.state === 'paused_auth') suspend('auth');
      else if (next.state === 'account_changed') suspend('accountChanged');
      return next;
    } catch {
      // A status read can race a switch/unmount; the next tick retries.
      return null;
    }
  }, [manager, suspend]);

  const runSync = useCallback(async () => {
    if (suspended.current) return null;
    const account = manager.getCurrent();
    if (!account) return null;
    setSyncing(true);
    try {
      const result = await account.runOnce();
      if (suspended.current || manager.getCurrent() !== account) return null;
      if (result.state === 'paused_auth') suspend('auth');
      else if (result.state === 'account_changed') suspend('accountChanged');
      return await refreshStatus();
    } finally {
      setSyncing(false);
    }
  }, [manager, refreshStatus, suspend]);

  const authRequired = useCallback(() => suspend('auth'), [suspend]);

  const handleAccountError = useCallback((error: unknown) => {
    if (isAccountMismatch(error)) suspend('accountChanged');
    else if (isUnauthorized(error)) suspend('auth');
  }, [suspend]);

  const logout = useCallback(async () => {
    if (loggingOut.current) return;
    loggingOut.current = true;
    try {
      const account = manager.getCurrent();
      // The server must revoke the session before the wallet locks. A 503 or
      // network failure throws and the UI keeps the account open.
      await signOut(account?.serverUserId ?? null);
      clearCachedAccount();
      try {
        await manager.close({ resumeLegacy: false });
      } catch {
        // Server session is gone; local data stays on disk regardless.
      }
      setState({ kind: 'suspended', reason: 'signedOut' });
      redirectToLogin('signed_out');
    } catch (error) {
      handleAccountError(error);
      throw error;
    } finally {
      loggingOut.current = false;
    }
  }, [manager, handleAccountError]);

  const signOutAnyway = useCallback(async () => {
    if (loggingOut.current) return;
    loggingOut.current = true;
    try {
      const account = manager.getCurrent();
      await signOut(account?.serverUserId ?? null);
      clearCachedAccount();
      try {
        await manager.close({ resumeLegacy: false });
      } catch {
        // ignore
      }
      redirectToLogin('signed_out');
    } catch {
      setState({ kind: 'error', reason: 'generic' });
    } finally {
      loggingOut.current = false;
    }
  }, [manager]);

  const withAccount = useCallback(
    async <T,>(task: (account: NonNullable<ReturnType<AccountSyncManager['getCurrent']>>) => Promise<T>) => {
      const account = manager.getCurrent();
      if (!account) throw new Error('account is not open');
      try {
        return await task(account);
      } catch (error) {
        handleAccountError(error);
        throw error;
      }
    },
    [handleAccountError, manager]
  );

  const accountValue = useMemo<AccountContextValue | null>(() => {
    if (state.kind !== 'ready') return null;
    return {
      descriptor: state.descriptor,
      identity: state.identity,
      status,
      syncing,
      lastError: status?.lastError ?? null,
      syncNow: runSync,
      refreshStatus,
      logout,
      async getConflicts(openOnly = true): Promise<SyncConflictRecord[]> {
        return withAccount((account) => account.getConflicts(openOnly));
      },
      async resolveConflict(id: number, resolution: SyncConflictResolution): Promise<void> {
        await withAccount(async (account) => {
          await account.resolveConflict(id, resolution);
        });
        await refreshStatus();
      },
      async listSessions(): Promise<{ currentSessionId: string; sessions: SessionInfo[] }> {
        try {
          const result = await listSessions(state.descriptor.ownerId);
          return result;
        } catch (error) {
          handleAccountError(error);
          throw error;
        }
      },
      async revokeSession(id: string): Promise<void> {
        try {
          await revokeSession(id, state.descriptor.ownerId);
        } catch (error) {
          handleAccountError(error);
          throw error;
        }
      },
      async revokeOtherSessions(): Promise<number> {
        try {
          return await revokeOtherSessions(state.descriptor.ownerId);
        } catch (error) {
          handleAccountError(error);
          throw error;
        }
      },
      authRequired,
    };
  }, [authRequired, handleAccountError, logout, refreshStatus, runSync, state, status, syncing, withAccount]);

  // Screens that await a network/file-picker action assert the active identity
  // right before writing. The guard follows the manager across account switches.
  useEffect(() => {
    installAccountWriteGuard({
      getIdentity: () => manager.getIdentity(),
      assertWritable: (expected) => manager.assertWritable(expected),
    });
    return () => installAccountWriteGuard(null);
  }, [manager]);

  // Boot once per page. A StrictMode remount reuses the in-flight promise so a
  // second setup cannot race the first one into a closed manager.
  useEffect(() => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    void boot();
    return () => {
      // Defer the close so React StrictMode's immediate re-run keeps the same
      // manager. A real unmount or full navigation releases the Web Lock.
      closeTimer.current = setTimeout(() => {
        closeTimer.current = null;
        void manager.close({ resumeLegacy: false }).catch(() => {});
      }, 120);
    };
  }, [boot, manager]);

  useEffect(() => {
    if (state.kind !== 'ready') return;
    let active = true;
    const tick = () => {
      if (active) void refreshStatus();
    };
    tick();
    const interval = setInterval(tick, 4000);
    const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
    let pending: ReturnType<typeof setTimeout> | null = null;
    const wake = () => {
      if (!active || document.visibilityState === 'hidden') return;
      if (pending) clearTimeout(pending);
      pending = setTimeout(() => {
        pending = null;
        if (active) void runSync().catch(() => void refreshStatus());
      }, 350);
    };
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('pageshow', wake);
    document.addEventListener('visibilitychange', wake);
    connection?.addEventListener('change', wake);
    return () => {
      active = false;
      if (pending) clearTimeout(pending);
      clearInterval(interval);
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('pageshow', wake);
      document.removeEventListener('visibilitychange', wake);
      connection?.removeEventListener('change', wake);
    };
  }, [state.kind, refreshStatus, runSync]);

  if (state.kind === 'ready' && accountValue) {
    return (
      <AccountProvider value={accountValue}>
        <ThemeProvider key={`${state.identity.ownerId}:${state.identity.generation}`}>
          <MetricsProvider owner={state.identity.ownerId} onError={handleAccountError}>
            <WalletLock owner={state.identity.ownerId}>
              <MetricsNavigation />
              {children}
            </WalletLock>
          </MetricsProvider>
        </ThemeProvider>
      </AccountProvider>
    );
  }
  // `ready` without a context value is a transient render between the state
  // update and the memo; keep the checking screen instead of private content.
  if (state.kind === 'ready') return null;

  const content = (() => {
    if (state.kind === 'checking') {
      return (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.bodyText}>{t('account.checking')}</Text>
        </View>
      );
    }
    if (state.kind === 'locked') {
      const busy = state.reason === 'busy';
      return (
        <View style={styles.center}>
          <Text style={styles.title}>
            {busy ? t('account.busyTitle') : t('account.unsupportedTitle')}
          </Text>
          <Text style={styles.bodyText}>
            {busy ? t('account.busyBody') : t('account.unsupportedBody')}
          </Text>
          <Pressable style={styles.button} onPress={() => void boot()}>
            <Text style={styles.buttonText}>{t('account.retry')}</Text>
          </Pressable>
        </View>
      );
    }
    if (state.kind === 'suspended') {
      const text =
        state.reason === 'auth'
          ? t('account.suspendedAuth')
          : state.reason === 'accountChanged'
            ? t('account.suspendedChanged')
            : t('account.signedOut');
      return (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.bodyText}>{text}</Text>
        </View>
      );
    }

    const title =
      state.reason === 'network'
        ? t('account.networkTitle')
        : state.reason === 'wrongOwner'
          ? t('account.wrongOwnerTitle')
          : state.reason === 'storage'
            ? t('account.storageTitle')
            : t('account.errorTitle');
    const body =
      state.reason === 'network'
        ? t('account.networkBody')
        : state.reason === 'wrongOwner'
          ? t('account.wrongOwnerBody')
          : state.reason === 'storage'
            ? t('account.storageBody')
            : t('account.errorBody');
    return (
      <View style={styles.center}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.bodyText}>{body}</Text>
        <Pressable style={styles.button} onPress={() => void boot()}>
          <Text style={styles.buttonText}>{t('account.retry')}</Text>
        </Pressable>
        <Pressable style={styles.linkButton} onPress={() => void signOutAnyway()}>
          <Text style={styles.linkText}>{t('account.signOutAnyway')}</Text>
        </Pressable>
      </View>
    );
  })();

  return content;
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.background,
      padding: spacing.xl,
      gap: spacing.md,
    },
    title: {
      fontSize: fontSize.xl,
      fontWeight: fontWeight.semibold,
      color: colors.text,
      textAlign: 'center',
    },
    bodyText: {
      fontSize: fontSize.md,
      color: colors.textMuted,
      textAlign: 'center',
      maxWidth: 420,
      lineHeight: 21,
    },
    button: {
      marginTop: spacing.sm,
      minHeight: 44,
      paddingHorizontal: spacing.xl,
      paddingVertical: spacing.md,
      borderRadius: radius.md,
      backgroundColor: colors.primary,
      justifyContent: 'center',
    },
    buttonText: {
      color: colors.onPrimary,
      fontSize: fontSize.md,
      fontWeight: fontWeight.semibold,
    },
    linkButton: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
    },
    linkText: {
      color: colors.textMuted,
      fontSize: fontSize.sm,
      textDecorationLine: 'underline',
    },
  });
