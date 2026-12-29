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
  ScrollView,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  SyncAccountMismatchError,
  type AccountSyncManager,
} from '../../sync/account';
import { AccountIdentityMismatchError, type AccountIdentity } from '../../sync/identity';
import { SyncAccountChangedError } from '../../sync/errors';
import { SyncLockBusyError, SyncLockUnsupportedError } from '../../sync/lock';
import { createAccountSyncManager } from '../../sync/expo';
import { subscribeLocalChanges } from '../../sync/localChanges';
import { SyncAuthError, SyncHttpError, SyncNetworkError } from '../../sync/transport';
import type {
  SyncConflictRecord,
  SyncConflictResolution,
  SyncStatus,
} from '../../sync/types';
import { MetricsNavigation, MetricsProvider } from './MetricsProvider';
import { WalletLock } from './WalletLock';
import { checkWebUpdate } from '../../components/WebPilotStatus';
import { browserWorkers } from '../../lib/browserWorkers';
import { getSetting } from '../../repositories/settingsRepo';
import { installAccountWriteGuard } from '../../services/accountGuard';
import { DEFAULT_LANGUAGE, LANGUAGES, Language, setLanguage } from '../../i18n';
import { Colors, fontSize, fontWeight, radius, spacing } from '../../theme';
import { ThemeProvider, webDark, webLight } from '../../theme/ThemeProvider';
import {
  AuthHttpError,
  AuthNetworkError,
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
  | { kind: 'error'; reason: 'network' | 'storage' | 'wrongOwner' | 'unknownOwner' | 'generic'; restoreOwner?: string }
  | { kind: 'suspended'; reason: 'auth' | 'accountChanged' | 'signedOut' };

type OpeningPhase = 'session' | 'local' | 'restore';

function ownerError(error: SyncAccountMismatchError | AccountIdentityMismatchError): GateState {
  const file = error instanceof SyncAccountMismatchError ? error : null;
  return {
    kind: 'error',
    reason: file?.storedOwner === null ? 'unknownOwner' : 'wrongOwner',
    restoreOwner: file?.canRestore ? file.requestedOwner : undefined,
  };
}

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
  const colors = scheme === 'dark' ? webDark : webLight;
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const manager = useMemo(() => createAccountSyncManager(), []);
  const [state, setState] = useState<GateState>({ kind: 'checking' });
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [openingPhase, setOpeningPhase] = useState<OpeningPhase>('session');
  const [slowOpening, setSlowOpening] = useState(false);
  const [canReload, setCanReload] = useState(false);
  const [missingResource, setMissingResource] = useState(false);
  const [reloading, setReloading] = useState(false);
  const reloadRequested = useRef(false);
  const booting = useRef<Promise<void> | null>(null);
  const suspended = useRef(false);
  const loggingOut = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Only a second tab denied the SQLite lock has no wallet or draft. Let
  // the owning tab update without requiring this attention screen to close.
  useEffect(() => {
    if (state.kind !== 'locked' || state.reason !== 'busy') return;
    const workers = browserWorkers();
    if (!workers) return;
    const passive = (event: MessageEvent) => {
      if (event.data?.type === 'CHECK_PASSIVE_TAB' && event.origin === location.origin) {
        event.ports[0]?.postMessage('NO_WALLET');
      }
    };
    workers.addEventListener('message', passive);
    return () => workers.removeEventListener('message', passive);
  }, [state]);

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
    async (user: CachedAccount, resumePolicy: 'revalidate' | 'trusted_offline', restoreFromServer = false) => {
      if (suspended.current) return;
      const account = await manager.switchTo(user.ownerId, { resumePolicy, restoreFromServer });
      const language = await getSetting('language');
      setLanguage(LANGUAGES.includes(language as Language) ? language as Language : DEFAULT_LANGUAGE);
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

  const boot = useCallback(async (restoreOwner?: string): Promise<void> => {
    if (booting.current) return booting.current;
    suspended.current = false;
    setOpeningPhase('session');
    setState({ kind: 'checking' });
    setStatus(null);

    const run = (async () => {
      let me: AuthUser | null = null;
      try {
        // Still ask the server: an explicit offline browser hint only shortens
        // this request, and cannot grant access without the existing descriptor
        // and the completed, owner-checked local wallet.
        const cachedOffline = readCachedAccount() &&
          typeof navigator !== 'undefined' && navigator.onLine === false;
        me = await fetchMe(cachedOffline ? { timeoutMs: 1500 } : undefined);
      } catch (error) {
        if (isTransientAuthFailure(error)) {
          const cached = restoreOwner ? null : readCachedAccount();
          if (cached) {
            try {
              setOpeningPhase('local');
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
                setState(ownerError(openError));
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

      // Another tab may have changed the session since the offer was displayed.
      if (restoreOwner && restoreOwner !== me.id) {
        clearCachedAccount();
        redirectToLogin('account_changed');
        return;
      }

      // Do not retain a previous owner's offline access if the new bootstrap fails.
      const previous = readCachedAccount();
      if (previous && previous.ownerId !== me.id) clearCachedAccount();
      try {
        setOpeningPhase(previous?.ownerId === me.id ? 'local' : 'restore');
        await openAccount(
          { ownerId: me.id, name: me.name || me.email, email: me.email },
          'revalidate',
          restoreOwner === me.id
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
        if (error instanceof SyncAccountChangedError) {
          clearCachedAccount();
          redirectToLogin('account_changed');
          return;
        }
        if (
          error instanceof SyncAccountMismatchError ||
          error instanceof AccountIdentityMismatchError
        ) {
          if (readCachedAccount()?.ownerId === me.id) clearCachedAccount();
          setState(ownerError(error));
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

  const reloadDocument = useCallback(() => {
    if (reloadRequested.current) return;
    reloadRequested.current = true;
    setReloading(true);
    // A full document retry releases this page's worker and SQLite handles.
    // Never start a second open against a possibly still-running restore.
    window.location.reload();
  }, []);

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

  // Keep the review stable across status polling. The write below rechecks
  // the snapshot, so a newer change cannot replace a choice under the finger.
  const getConflicts = useCallback(async (openOnly = true): Promise<SyncConflictRecord[]> => {
    if (state.kind !== 'ready') throw new Error('account is not open');
    return withAccount((account) => {
      account.assertIdentity(state.identity);
      return account.getConflicts(openOnly);
    });
  }, [state, withAccount]);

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
      getConflicts,
      async resolveConflict(conflict: SyncConflictRecord, resolution: SyncConflictResolution): Promise<void> {
        await withAccount(async (account) => {
          account.assertIdentity(state.identity);
          await account.resolveConflict(conflict, resolution);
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
  }, [authRequired, getConflicts, handleAccountError, logout, refreshStatus, runSync, state, status, syncing, withAccount]);

  // Screens that await a network/file-picker action assert the active identity
  // right before writing. The guard follows the manager across account switches.
  useEffect(() => {
    installAccountWriteGuard({
      getIdentity: () => manager.getIdentity(),
      assertWritable: (expected) => manager.assertWritable(expected),
    });
    return () => installAccountWriteGuard(null);
  }, [manager]);

  useEffect(() => {
    if (state.kind !== 'checking') return;
    setSlowOpening(false);
    setCanReload(false);
    // These timers only reveal feedback and a manual action. Large restores
    // keep running and may still finish successfully at any point.
    const slowTimer = setTimeout(() => setSlowOpening(true), 2000);
    const reloadTimer = setTimeout(() => setCanReload(true), 10000);
    return () => {
      clearTimeout(slowTimer);
      clearTimeout(reloadTimer);
    };
  }, [state.kind]);

  const canReportMissingResource = state.kind === 'checking' ||
    (state.kind === 'error' && state.reason === 'storage');
  useEffect(() => {
    if (!canReportMissingResource) {
      setMissingResource(false);
      return;
    }
    const workers = browserWorkers();
    if (!workers) return;
    const resourceUnavailable = (event: MessageEvent) => {
      const build = document.querySelector<HTMLMetaElement>('meta[name="trippocket-build"]')?.content;
      // Only this document's controlling worker and exact build can report a
      // failed wallet resource. Other tabs, old workers and messages are ignored.
      if (!workers.controller || event.source !== workers.controller ||
          !build || !/^[a-f0-9]{20}$/.test(build) ||
          !event.data || typeof event.data !== 'object' ||
          event.data.type !== 'WALLET_RESOURCE_UNAVAILABLE' ||
          event.data.version !== `trippocket-pilot-${build}`) return;
      setMissingResource(true);
    };
    workers.addEventListener('message', resourceUnavailable);
    return () => workers.removeEventListener('message', resourceUnavailable);
  }, [canReportMissingResource]);

  // Boot once per page. A StrictMode remount reuses the in-flight promise so a
  // second setup cannot race the first one into a closed manager.
  useEffect(() => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    checkWebUpdate();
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
    // Surface pending commits immediately if the profile opens before push.
    const account = manager.getCurrent();
    const unsubscribe = account && subscribeLocalChanges(account.db, tick);
    const interval = setInterval(tick, 4000);
    const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
    let pending: ReturnType<typeof setTimeout> | null = null;
    const leave = () => {
      if (pending) clearTimeout(pending);
      pending = null;
      // iOS may freeze this page at any moment. Only accelerate a queued
      // local save. Its SQLite record survives even if the request is cut off.
      if (!suspended.current && !loggingOut.current) manager.getCurrent()?.engine.flushLocalChangeSoon();
    };
    const wake = () => {
      if (!active || document.visibilityState === 'hidden') return;
      if (pending) clearTimeout(pending);
      pending = setTimeout(() => {
        pending = null;
        if (active) void runSync().catch(() => void refreshStatus());
      }, 350);
    };
    const visibility = () => document.hidden ? leave() : wake();
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', visibility);
    connection?.addEventListener('change', wake);
    return () => {
      active = false;
      unsubscribe?.();
      if (pending) clearTimeout(pending);
      clearInterval(interval);
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', visibility);
      connection?.removeEventListener('change', wake);
    };
  }, [manager, state.kind, refreshStatus, runSync]);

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
    if (state.kind === 'checking' ||
        (state.kind === 'error' && state.reason === 'storage' && missingResource)) {
      const build = typeof document === 'undefined' ? null :
        document.querySelector<HTMLMetaElement>('meta[name="trippocket-build"]')?.content;
      return (
        <SafeAreaView style={styles.openingScreen} testID="account-checking">
          <ScrollView contentContainerStyle={styles.openingContent}>
            {missingResource ? (
              <Text style={styles.title} testID="account-opening-missing" accessibilityLiveRegion="polite">
                {t('account.openingMissingTitle')}
              </Text>
            ) : (
              <>
                <ActivityIndicator color={colors.primary} />
                <Text style={styles.bodyText} testID={slowOpening ? 'account-opening-phase' : undefined}
                  accessibilityLiveRegion="polite">
                  {t(slowOpening ? `account.opening_${openingPhase}` : 'account.checking')}
                </Text>
              </>
            )}
            {(slowOpening || missingResource) && build && (
              <Text style={styles.versionText} testID="account-opening-version">
                {t('account.build', { version: build.slice(0, 8) })}
              </Text>
            )}
            {(canReload || missingResource) && (
              <>
                <Text style={styles.bodyText}>
                  {t(missingResource ? 'account.openingMissingHint' :
                    openingPhase === 'restore' ? 'account.openingRestoreReloadHint' : 'account.openingReloadHint')}
                </Text>
                <Pressable style={styles.button} accessibilityRole="button"
                  testID="account-opening-reload" disabled={reloading} onPress={reloadDocument}>
                  <Text style={styles.buttonText}>
                    {t(reloading ? 'account.openingReloading' : 'account.openingReload')}
                  </Text>
                </Pressable>
              </>
            )}
          </ScrollView>
        </SafeAreaView>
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

    const key = state.reason === 'generic' ? 'error' : state.reason;
    const restoreOwner = state.restoreOwner;
    return (
      <SafeAreaView style={styles.openingScreen}>
        <ScrollView contentContainerStyle={styles.openingContent}>
          <Text style={styles.title}>{t(`account.${key}Title`)}</Text>
          <Text style={styles.bodyText}>{t(`account.${key}Body`)}</Text>
          {restoreOwner && <>
            <Text style={styles.bodyText}>{t('account.serverCopyHint')}</Text>
            <Pressable accessibilityRole="button" style={styles.button} onPress={() => void boot(restoreOwner)}>
              <Text style={styles.buttonText}>{t('account.openServerCopy')}</Text>
            </Pressable>
          </>}
          <Pressable accessibilityRole="button" style={restoreOwner ? styles.linkButton : styles.button} onPress={() => void boot()}>
            <Text style={restoreOwner ? styles.linkText : styles.buttonText}>{t('account.retry')}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.linkButton} onPress={() => void signOutAnyway()}>
            <Text style={styles.linkText}>{t('account.signOutAnyway')}</Text>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    );
  })();

  return content;
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    openingScreen: {
      flex: 1,
      backgroundColor: colors.background,
    },
    openingContent: {
      flexGrow: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: spacing.xl,
      gap: spacing.md,
    },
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
    versionText: {
      fontSize: fontSize.xs,
      color: colors.textMuted,
      textAlign: 'center',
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
      textAlign: 'center',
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
