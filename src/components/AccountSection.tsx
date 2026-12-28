import { Ionicons } from '@expo/vector-icons';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { PinSettings } from '../providers/auth/WalletLock';
import { useAccount } from '../providers/auth/context';
import {
  AuthHttpError,
  AuthNetworkError,
  AuthUnavailableError,
} from '../providers/auth/authApi';
import type { SessionInfo } from '../providers/auth/types';
import type { SyncStatus } from '../sync/types';
import { ProductMetricsSettings } from './ProductMetricsSettings';
import { BuildStatus } from './BuildStatus';
import { useUpdateHold } from './WebPilotStatus';
import { RequestTimeout } from '../lib/requestDeadline';
import { confirmAction, notify } from './feedback';
import { Colors, fontSize, fontWeight, radius, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type StatusKind =
  | 'syncing'
  | 'conflict'
  | 'offline'
  | 'authRequired'
  | 'error'
  | 'pending'
  | 'synced'
  | 'idle';

function statusKind(status: SyncStatus | null, syncing: boolean): StatusKind {
  if (syncing || status?.state === 'running') return 'syncing';
  // The last run can still say "conflict" after the final local decision.
  if ((status?.conflictCount ?? 0) > 0) return 'conflict';
  if (status?.state === 'paused_auth') return 'authRequired';
  if (status?.state === 'offline') return 'offline';
  if (status?.state === 'error') return 'error';
  if ((status?.pendingCount ?? 0) > 0) return 'pending';
  if (status?.lastSuccessAt) return 'synced';
  return 'idle';
}

function statusColor(kind: StatusKind, colors: Colors): string {
  switch (kind) {
    case 'synced':
      return colors.success;
    case 'offline':
    case 'pending':
      return colors.warning;
    case 'conflict':
    case 'authRequired':
    case 'error':
      return colors.danger;
    case 'syncing':
      return colors.primary;
    default:
      return colors.textMuted;
  }
}

/**
 * Account/sync status for the web PWA. Rendered only when the web gate has
 * opened an account; native keeps the local wallet without registration.
 */
export function AccountSection() {
  const { t, i18n } = useTranslation();
  const account = useAccount();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [sessionOpen, setSessionOpen] = useState(false);
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionsBusy, setSessionsBusy] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  useUpdateHold(sessionsBusy || loggingOut);

  const loadSessions = useCallback(async () => {
    if (!account) return;
    setSessionsBusy(true);
    setSessionsError(null);
    try {
      const result = await account.listSessions();
      setSessions(result.sessions);
      setCurrentSessionId(result.currentSessionId);
    } catch (error) {
      const key = error instanceof AuthNetworkError
        ? (error.cause instanceof RequestTimeout ? 'timeout' : 'network')
        : error instanceof AuthHttpError && error.status >= 500 ? 'server'
        : error instanceof AuthHttpError && error.status === 429 ? 'rateLimit'
        : error instanceof AuthHttpError && error.status === 200 ? 'protocol' : 'request';
      setSessionsError(t(`account.issue_${key}`));
    } finally {
      setSessionsBusy(false);
    }
  }, [account, t]);

  if (!account) return null;

  const kind = statusKind(account.status, account.syncing);
  const statusLabel = t(`account.status_${kind}`);
  const pending = account.status?.pendingCount ?? 0;
  const conflicts = account.status?.conflictCount ?? 0;
  const host = typeof window !== 'undefined' ? window.location?.host : null;

  const issue = account.status?.issue;
  const retryAt = account.status?.nextRetryAt;
  const waiting = !!retryAt && retryAt > Date.now();
  const reconnect = kind === 'offline' || kind === 'error';
  const time = (stamp: number) => new Date(stamp).toLocaleString(i18n.language, {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });

  async function syncNow() {
    try {
      const current = await account!.syncNow();
      if (!current) return;
      if (current.state === 'offline') {
        notify(current.issue && current.issue !== 'network'
          ? t(`account.issue_${current.issue}`) : t('account.syncOffline'));
      } else if (current.state === 'error') {
        notify(t('account.syncError'));
      } else if (current.state === 'success' && !current.pendingCount && !current.conflictCount) {
        notify(t('account.syncDone'));
        if (sessionOpen && sessionsError) void loadSessions();
      }
    } catch (error) {
      if (error instanceof AuthUnavailableError || error instanceof AuthNetworkError) {
        notify(t('account.syncOffline'));
      } else {
        notify(t('account.syncError'));
      }
    }
  }

  async function logout() {
    if (loggingOut) return;
    const ok = await confirmAction({
      message: t('account.logoutConfirm'),
      confirmLabel: t('account.logout'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    setLoggingOut(true);
    try {
      await account!.logout();
    } catch (error) {
      // 503/network: do not claim success, do not clear local data.
      if (
        error instanceof AuthUnavailableError ||
        error instanceof AuthNetworkError ||
        (error instanceof AuthHttpError && error.status >= 500)
      ) {
        notify(t('account.logoutFailed'));
      } else {
        notify(t('account.logoutFailed'));
      }
      setLoggingOut(false);
    }
  }

  async function revoke(session: SessionInfo) {
    const ok = await confirmAction({
      message: t('account.revokeConfirm'),
      confirmLabel: t('account.revoke'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await account!.revokeSession(session.id);
      await loadSessions();
      notify(t('account.revoked'));
    } catch (error) {
      notify(t('account.revokeFailed'));
    }
  }

  async function revokeOthers() {
    const ok = await confirmAction({
      message: t('account.revokeOthersConfirm'),
      confirmLabel: t('account.revokeOthers'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    try {
      const count = await account!.revokeOtherSessions();
      await loadSessions();
      notify(t('account.revokedOthers', { count }));
    } catch (error) {
      notify(t('account.revokeFailed'));
    }
  }

  return (
    <View style={styles.section}>
      <Text style={styles.label}>
        {t('account.title')}{account.descriptor.email.endsWith('@trippocket.test') ? ' · ' + t('account.test') : ''}
      </Text>
      <View style={styles.card}>
        <View style={styles.identityRow}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {(account.descriptor.name || account.descriptor.email).slice(0, 1).toUpperCase()}
            </Text>
          </View>
          <View style={styles.identityText}>
            <Text style={styles.name} numberOfLines={1}>
              {account.descriptor.name || t('account.defaultName')}
            </Text>
            {account.descriptor.name !== account.descriptor.email && (
              <Text style={styles.email} numberOfLines={1}>{account.descriptor.email}</Text>
            )}
          </View>
        </View>

        <View style={styles.statusRow}>
          <View style={[styles.dot, { backgroundColor: statusColor(kind, colors) }]} />
          <Text style={[styles.status, { color: statusColor(kind, colors) }]}>
            {statusLabel}
          </Text>
          {account.status?.lastSuccessAt ? (
            <Text style={styles.lastSuccess} numberOfLines={1}>
              {t('account.lastSuccess', {
                when: time(account.status.lastSuccessAt),
              })}
            </Text>
          ) : null}
        </View>

        {issue ? (
          <Text style={styles.pendingHint} accessibilityLiveRegion="polite" testID="sync-diagnosis">
            {t(`account.issue_${issue}`)}
            {account.status?.httpStatus ? ` (HTTP ${account.status.httpStatus})` : ''}
            {waiting ? ' ' + t('account.retryTime', { when: time(retryAt) }) : ''}
          </Text>
        ) : null}
        <View style={styles.build}>
          {host ? <Text style={styles.email} selectable>{t('account.server', { host })}</Text> : null}
          <BuildStatus />
        </View>
        {pending > 0 ? (
          <Text style={styles.pendingHint}>
            {t('account.pendingOnDevice', { count: pending })}
          </Text>
        ) : null}

        <View style={styles.buttonRow}>
          <Pressable
            style={[styles.button, (account.syncing || waiting) && styles.buttonDisabled]}
            onPress={() => void syncNow()}
            disabled={account.syncing || waiting}
            accessibilityRole="button"
          >
            {account.syncing ? (
              <ActivityIndicator color={colors.onPrimary} size="small" />
            ) : (
              <View style={styles.inline}>
                <Ionicons name="sync-outline" size={18} color={colors.onPrimary} />
                <Text style={styles.buttonText}>{t(reconnect ? 'account.reconnect' : 'account.syncNow')}</Text>
              </View>
            )}
          </Pressable>
          {conflicts > 0 ? (
            <Pressable
              style={[styles.button, styles.buttonDanger]}
              onPress={() => router.push('/conflicts')}
              accessibilityRole="button"
            >
              <Text style={styles.buttonText}>
                {t('account.conflicts', { count: conflicts })}
              </Text>
            </Pressable>
          ) : null}
        </View>

      </View>

      <Text style={styles.localHint}>
        {pending > 0 ? t('account.localOnlyHint') : t('account.backupHint')}
      </Text>

      <Text style={[styles.label, { marginTop: spacing.md }]}>{t('settings.protection')}</Text>
      <View style={styles.card}>
        <Pressable
          style={[styles.linkRow, { borderTopWidth: 0, paddingTop: 0 }]}
          onPress={() => {
            if (!sessionOpen && !sessionsBusy) void loadSessions();
            setSessionOpen(!sessionOpen);
          }}
          accessibilityRole="button"
        >
          <View style={styles.inline}>
            <Ionicons name="phone-portrait-outline" size={19} color={colors.primary} />
            <Text style={styles.linkLabel}>{t('account.sessions')}</Text>
          </View>
          <Text style={styles.linkAction}>
            {sessionOpen ? t('common.cancel') : t('account.manage')}
          </Text>
        </Pressable>

        {sessionOpen ? (
          <View style={styles.sessions}>
            {sessionsBusy ? (
              <ActivityIndicator color={colors.primary} />
            ) : sessionsError ? (
              <Text style={styles.errorText}>{sessionsError}</Text>
            ) : (
              <>
                {(sessions ?? []).map((session) => {
                  const current = session.id === currentSessionId;
                  return (
                    <View key={session.id} style={styles.sessionRow}>
                      <View style={styles.sessionInfo}>
                        <Text style={styles.sessionDevice} numberOfLines={1}>
                          {deviceLabel(session.userAgent) || t('account.unknownDevice')}
                        </Text>
                        <Text style={styles.sessionDate}>
                          {formatSessionDate(session.createdAt, i18n.language)}
                        </Text>
                        {current ? (
                          <Text style={styles.currentBadge}>{t('account.thisDevice')}</Text>
                        ) : null}
                      </View>
                      {current ? null : (
                        <Pressable
                          style={styles.smallButton}
                          onPress={() => void revoke(session)}
                          accessibilityRole="button"
                        >
                          <Text style={styles.smallButtonText}>{t('account.revoke')}</Text>
                        </Pressable>
                      )}
                    </View>
                  );
                })}
                {(sessions ?? []).length > 1 ? (
                  <Pressable
                    style={styles.smallButton}
                    onPress={() => void revokeOthers()}
                    accessibilityRole="button"
                  >
                    <Text style={styles.smallButtonText}>{t('account.revokeOthers')}</Text>
                  </Pressable>
                ) : null}
              </>
            )}
          </View>
        ) : null}

        <View style={styles.inline}>
          <Ionicons name="lock-closed-outline" size={19} color={colors.primary} />
          <Text style={styles.linkLabel}>{t('settings.deviceLock')}</Text>
        </View>
        <PinSettings />
        <ProductMetricsSettings />
        <Pressable
          style={[styles.linkRow, styles.logoutRow]}
          onPress={() => void logout()}
          disabled={loggingOut}
          accessibilityRole="button"
        >
          <Text style={styles.logoutText}>
            {loggingOut ? t('account.loggingOut') : t('account.logout')}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function deviceLabel(userAgent: string | null): string {
  if (!userAgent) return '';
  if (/iPhone|iPad|iPod/i.test(userAgent)) return 'iPhone / iPad';
  if (/Android/i.test(userAgent)) return 'Android';
  if (/Macintosh|Mac OS X/i.test(userAgent)) return 'Mac';
  if (/Windows/i.test(userAgent)) return 'Windows';
  if (/Linux/i.test(userAgent)) return 'Linux';
  return userAgent.slice(0, 48);
}

function formatSessionDate(value: string | Date, locale: string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleString(locale, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    section: { gap: spacing.sm },
    label: { fontSize: 17, fontWeight: '600', color: colors.text, letterSpacing: -0.4 },
    inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    build: { gap: 6, paddingTop: 10, borderTopColor: colors.border, borderTopWidth: 1 },
    card: {
      backgroundColor: colors.surface,
      borderRadius: 22,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.lg,
      gap: spacing.md,
    },
    identityRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    avatar: {
      width: 46,
      height: 46,
      borderRadius: 17,
      backgroundColor: colors.primaryMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarText: {
      color: colors.primary,
      fontSize: fontSize.md,
      fontWeight: fontWeight.semibold,
    },
    identityText: { flex: 1, minWidth: 0 },
    name: { fontSize: fontSize.md, color: colors.text, fontWeight: fontWeight.semibold },
    email: { fontSize: fontSize.xs, color: colors.textMuted, marginTop: 1 },
    statusRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
    dot: { width: 8, height: 8, borderRadius: 4 },
    status: { fontSize: fontSize.sm, fontWeight: fontWeight.medium },
    lastSuccess: { fontSize: fontSize.xs, color: colors.textFaint, flexShrink: 1 },
    pendingHint: {
      fontSize: fontSize.xs,
      color: colors.warning,
      backgroundColor: colors.surfaceAlt,
      borderRadius: radius.sm,
      padding: spacing.sm,
    },
    buttonRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    button: {
      minHeight: 46, flexGrow: 1,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.pill,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buttonDanger: { backgroundColor: colors.danger },
    buttonDisabled: { opacity: 0.6 },
    buttonText: {
      color: colors.onPrimary,
      fontSize: fontSize.sm,
      fontWeight: fontWeight.semibold,
    },
    linkRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 44,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      paddingTop: spacing.sm,
    },
    linkLabel: { fontSize: fontSize.sm, color: colors.text },
    linkAction: { fontSize: fontSize.sm, color: colors.primary },
    sessions: { gap: spacing.sm },
    sessionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      paddingVertical: spacing.sm,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    sessionInfo: { flex: 1, minWidth: 0 },
    sessionDevice: { fontSize: fontSize.sm, color: colors.text },
    sessionDate: { fontSize: fontSize.xs, color: colors.textFaint, marginTop: 1 },
    currentBadge: {
      marginTop: 2,
      fontSize: fontSize.xs,
      color: colors.success,
      fontWeight: fontWeight.medium,
    },
    smallButton: {
      minHeight: 36,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    smallButtonText: { fontSize: fontSize.xs, color: colors.danger },
    logoutRow: { justifyContent: 'center' },
    logoutText: { color: colors.danger, fontSize: fontSize.sm, fontWeight: fontWeight.medium },
    localHint: {
      fontSize: fontSize.xs,
      color: colors.textFaint,
      lineHeight: 17,
    },
    errorText: { fontSize: fontSize.sm, color: colors.danger },
  });
