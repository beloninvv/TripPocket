import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { ModalHeader } from '../src/components/ModalHeader';
import { confirmAction, notify } from '../src/components/feedback';
import { useAccount } from '../src/providers/auth/context';
import { DEFAULT_LANGUAGE, setLanguage } from '../src/i18n';
import { categoryLabel } from '../src/lib/category';
import { getCategory } from '../src/repositories/categoriesRepo';
import { getSphere } from '../src/repositories/spheresRepo';
import { getTrip } from '../src/repositories/tripsRepo';
import { describeSettingConflict, type ConflictPreview } from '../src/services/settingConflict';
import { ConflictChangedError } from '../src/sync/errors';
import type { JsonObject, SyncConflictRecord, SyncConflictResolution } from '../src/sync/types';
import { Colors, fontSize, fontWeight, radius, spacing } from '../src/theme';
import { useTheme } from '../src/theme/ThemeProvider';

const ENTITY_KEYS: Record<string, string> = {
  spheres: 'sync.entity_spheres',
  categories: 'sync.entity_categories',
  trips: 'sync.entity_trips',
  transactions: 'sync.entity_transactions',
  templates: 'sync.entity_templates',
  rates: 'sync.entity_rates',
  funds: 'sync.entity_funds',
  fund_entries: 'sync.entity_fund_entries',
  settings: 'sync.entity_settings',
};

const SUMMARY_FIELDS = [
  'name',
  'type',
  'amount',
  'currency',
  'note',
  'spent_at',
  'base_currency',
  'key',
] as const;

function summarize(data: JsonObject | null, deleted: boolean | null): string {
  if (deleted) return '—';
  if (!data) return '—';
  const parts: string[] = [];
  for (const field of SUMMARY_FIELDS) {
    const value = data[field];
    if (value == null || value === '') continue;
    if (typeof value === 'string' || typeof value === 'number') {
      const text = typeof value === 'number' ? String(Number(value.toPrecision(8))) : value;
      parts.push(`${field}: ${text.length > 60 ? `${text.slice(0, 57)}…` : text}`);
    }
  }
  return parts.length > 0 ? parts.join(' · ') : '—';
}

type Review = { conflict: SyncConflictRecord; preview: ConflictPreview };

async function describeConflict(conflict: SyncConflictRecord, t: TFunction): Promise<ConflictPreview> {
  if (conflict.entity === 'settings') {
    return describeSettingConflict(conflict, t, async (key, id) => {
      if (key === 'active_trip_id') return (await getTrip(id))?.name ?? null;
      if (key === 'last_sphere') return (await getSphere(id))?.name ?? null;
      const category = await getCategory(id);
      return category ? categoryLabel(category, t) : null;
    });
  }
  return {
    title: t(ENTITY_KEYS[conflict.entity] ?? 'conflicts.unknownEntity'),
    local: summarize(conflict.localData, null),
    server: summarize(conflict.remoteData, conflict.remoteDeleted),
    identical: false,
  };
}

/**
 * Explicit, per-conflict resolution. There is no automatic last-writer-wins:
 * the user sees both versions and chooses. Resolution errors stay visible so a
 * failed dependency recovery is never reported as success.
 */
export default function ConflictsScreen() {
  const { t, i18n } = useTranslation();
  const account = useAccount();
  const router = useRouter();
  const getConflicts = account?.getConflicts;
  const { colors, applyStoredMode } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [loading, setLoading] = useState(true);
  const [resolving, setResolving] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(async (notice: string | null = null) => {
    if (!getConflicts) return;
    const run = ++request.current;
    setLoading(true);
    setError(notice);
    try {
      const open = await getConflicts(true);
      const next = await Promise.all(open.map(async conflict => ({
        conflict,
        preview: await describeConflict(conflict, t),
      })));
      if (request.current === run) setReviews(next);
    } catch {
      if (request.current === run) {
        setReviews([]);
        setError(t('conflicts.loadFailed'));
      }
    } finally {
      if (request.current === run) setLoading(false);
    }
  }, [getConflicts, t]);

  useFocusEffect(
    useCallback(() => {
      void load();
      return () => { request.current++; };
    }, [load])
  );

  async function resolve({ conflict, preview }: Review, resolution: SyncConflictResolution) {
    if (!account || resolving !== null) return;
    const run = request.current;
    setResolving(conflict.id);
    try {
      if (resolution === 'use_remote' && !preview.identical) {
        const ok = await confirmAction({
          message: conflict.entity === 'settings'
            ? t('conflicts.confirmSetting', { name: preview.title })
            : t('conflicts.useRemoteConfirm'),
          confirmLabel: t('conflicts.useRemote'),
          cancelLabel: t('common.cancel'),
          destructive: true,
        });
        if (!ok || run !== request.current) return;
      }
      await account.resolveConflict(conflict, resolution);
      if (run !== request.current) return;
      // These values were already written under the sync capture guard.
      // Refresh the interface without creating another dirty preference.
      if (conflict.entity === 'settings') {
        const value = (resolution === 'use_remote' ? conflict.remoteData : conflict.localData)?.value;
        if (conflict.key === 'theme') {
          applyStoredMode(value === 'light' || value === 'dark' ? value : 'system');
        } else if (conflict.key === 'language') {
          setLanguage(value === 'en' || value === 'ru' ? value : DEFAULT_LANGUAGE);
        }
      }
      notify(t('conflicts.resolved'));
      void account.syncNow().catch(() => {});
      await load();
    } catch (err) {
      if (run !== request.current) return;
      if (err instanceof ConflictChangedError) {
        await load(t('conflicts.changed'));
      } else {
        setError(t('conflicts.resolveFailed'));
        notify(t('conflicts.resolveFailed'));
      }
    } finally {
      setResolving(null);
    }
  }

  return (
    <View style={styles.container}>
      <ModalHeader title={t('conflicts.title')} onClose={() => router.back()} />
      {!account ? (
        <View style={styles.center}>
          <Text style={styles.empty}>{t('conflicts.unavailable')}</Text>
        </View>
      ) : loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.body}>
          {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
          {!error && reviews.length === 0 ? <Text style={styles.empty}>{t('conflicts.empty')}</Text> : null}
          {reviews.some(item => !item.preview.identical) ? (
            <Text style={styles.hint}>
              {reviews.every(item => item.conflict.entity === 'settings')
                ? t('conflicts.settingHint') : t('conflicts.hint')}
            </Text>
          ) : null}
          {reviews.map(review => {
            const { conflict, preview } = review;
            const setting = conflict.entity === 'settings';
            return (
              <View key={conflict.id} style={styles.card}>
                <Text style={styles.cardTitle}>{preview.title}</Text>
                <Text style={styles.cardDate}>
                  {new Date(conflict.createdAt).toLocaleString(i18n.language)}
                </Text>
                <View style={styles.side}>
                  <Text style={styles.sideLabel}>
                    {t(preview.identical ? 'conflicts.identical' : 'conflicts.local')}
                  </Text>
                  <Text style={styles.sideValue} selectable>{preview.local}</Text>
                </View>
                {!preview.identical ? (
                  <View style={styles.side}>
                    <Text style={styles.sideLabel}>{t('conflicts.server')}</Text>
                    <Text style={styles.sideValue} selectable>{preview.server}</Text>
                  </View>
                ) : null}
                <View style={styles.buttonRow}>
                  {resolving === conflict.id ? (
                    <ActivityIndicator style={styles.button} color={colors.primary} />
                  ) : preview.identical ? (
                    <Pressable
                      style={[styles.button, styles.buttonPrimary]}
                      onPress={() => void resolve(review, 'use_remote')}
                      disabled={resolving !== null}
                      accessibilityRole="button"
                    >
                      <Text style={styles.buttonText}>{t('conflicts.confirmMatch')}</Text>
                    </Pressable>
                  ) : (
                    <>
                      <Pressable
                        style={[styles.button, styles.buttonPrimary]}
                        onPress={() => void resolve(review, 'keep_local')}
                        disabled={resolving !== null}
                        accessibilityRole="button"
                      >
                        <Text style={styles.buttonText}>
                          {t(setting ? 'conflicts.fromDevice' : 'conflicts.keepLocal')}
                        </Text>
                      </Pressable>
                      <Pressable
                        style={[styles.button, setting ? styles.buttonSecondary : styles.buttonDanger]}
                        onPress={() => void resolve(review, 'use_remote')}
                        disabled={resolving !== null}
                        accessibilityRole="button"
                      >
                        <Text style={[styles.buttonText, setting && styles.buttonSecondaryText]}>
                          {t(setting ? 'conflicts.fromServer' : 'conflicts.useRemote')}
                        </Text>
                      </Pressable>
                    </>
                  )}
                </View>
              </View>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
    body: { width: '100%', maxWidth: 560, alignSelf: 'center', padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
    hint: { fontSize: fontSize.sm, color: colors.textMuted, lineHeight: 20 },
    error: {
      fontSize: fontSize.sm,
      color: colors.danger,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.danger,
      borderRadius: radius.md,
      padding: spacing.md,
    },
    empty: { textAlign: 'center', color: colors.textFaint, fontSize: fontSize.md },
    card: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 22,
      padding: spacing.lg,
      gap: spacing.sm,
    },
    cardTitle: { fontSize: fontSize.lg, fontWeight: fontWeight.semibold, color: colors.text },
    cardDate: { fontSize: fontSize.xs, color: colors.textFaint },
    side: {
      backgroundColor: colors.surfaceAlt,
      borderRadius: radius.sm,
      padding: spacing.md,
      gap: 2,
    },
    sideLabel: { fontSize: fontSize.xs, color: colors.textMuted, fontWeight: fontWeight.medium },
    sideValue: { fontSize: fontSize.md, color: colors.text, lineHeight: 22 },
    buttonRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
    button: {
      flex: 1,
      minHeight: 48,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
    },
    buttonPrimary: { backgroundColor: colors.primary },
    buttonSecondary: { backgroundColor: colors.primaryMuted },
    buttonSecondaryText: { color: colors.primary },
    buttonDanger: { backgroundColor: colors.danger },
    buttonText: {
      color: colors.onPrimary,
      fontSize: fontSize.sm,
      fontWeight: fontWeight.semibold,
      textAlign: 'center',
    },
  });
