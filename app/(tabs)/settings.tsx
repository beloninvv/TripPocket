import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { AccountSection } from '../../src/components/AccountSection';
import { WebFeedback } from '../../src/components/WebFeedback';
import { useUpdateHold } from '../../src/components/WebPilotStatus';
import { BackupPreview } from '../../src/components/BackupPreview';
import type { BackupReview } from '../../src/services/backupReview';
import { CurrencyPicker } from '../../src/components/CurrencyPicker';
import { confirmAction, notify } from '../../src/components/feedback';
import { Screen } from '../../src/components/Screen';
import { LANGUAGES, Language, setLanguage } from '../../src/i18n';
import {
  getSetting,
  setSetting,
  type SettingKey,
} from '../../src/repositories/settingsRepo';
import { lastRatesUpdate } from '../../src/repositories/ratesRepo';
import {
  assertWriteIdentity,
  captureWriteIdentity,
} from '../../src/services/accountGuard';
import { exportCsv, exportJson, importJson } from '../../src/services/export';
import { fetchAndCacheRates } from '../../src/services/currency';
import { AccountIdentityMismatchError } from '../../src/sync/identity';
import { formatDay } from '../../src/lib/date';
import { Colors, fontSize, fontWeight, radius, spacing } from '../../src/theme';
import { ThemeMode, useTheme } from '../../src/theme/ThemeProvider';

const LANGUAGE_LABELS: Record<Language, string> = { ru: 'Русский', en: 'English' };
const THEME_MODES: ThemeMode[] = ['system', 'light', 'dark'];

export default function SettingsScreen() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { colors, mode, setMode } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const [baseCurrency, setBaseCurrency] = useState('RUB');
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [preview, setPreview] = useState<BackupReview | null>(null);
  const [feedback, setFeedback] = useState(false);
  useUpdateHold(!!busy || !!preview);
  const choice = useRef<((approved: boolean) => void) | null>(null);
  const focus = useRef(0);
  const currencyRead = useRef(0);
  const settleReview = useCallback((approved: boolean) => {
    const resolve = choice.current;
    choice.current = null;
    setPreview(null);
    resolve?.(approved);
  }, []);

  useFocusEffect(useCallback(() => {
    const read = ++currencyRead.current;
    getSetting('base_currency').then(value => {
      if (read === currencyRead.current) setBaseCurrency(value || 'RUB');
    }).catch(() => {});
    return () => {
      currencyRead.current++;
      focus.current++;
      settleReview(false);
    };
  }, [settleReview]));

  useEffect(() => {
    lastRatesUpdate(baseCurrency).then(setLastUpdate);
  }, [baseCurrency]);

  function savePreference(key: SettingKey, value: string) {
    const identity = captureWriteIdentity();
    try {
      assertWriteIdentity(identity);
    } catch {
      return;
    }
    setSetting(key, value).catch(() => {});
  }

  function changeLang(next: Language) {
    setLanguage(next);
    savePreference('language', next);
  }

  function changeBaseCurrency(next: string) {
    currencyRead.current++;
    setBaseCurrency(next);
    savePreference('base_currency', next);
  }

  async function refreshRates() {
    setBusy('rates');
    try {
      const ok = await fetchAndCacheRates(baseCurrency);
      if (ok) setLastUpdate(await lastRatesUpdate(baseCurrency));
      notify(ok ? t('settings.ratesUpdated') : t('analytics.ratesMissing'));
    } finally {
      setBusy(null);
    }
  }

  async function runExport(kind: 'csv' | 'json') {
    setBusy(kind);
    try {
      await (kind === 'csv' ? exportCsv() : exportJson());
      notify(t('settings.exportStarted'));
    } catch (e) {
      notify(t('common.error'), e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function runImport() {
    const started = focus.current;
    // On web open the picker in the original tap. Destructive confirmation
    // comes after the file has been read and the user has seen its contents.
    const ok = Platform.OS === 'web' || await confirmAction({
      message: `${t('settings.importConfirm')}\n\n${t('settings.importSyncWarning')}`,
      confirmLabel: t('common.done'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    setBusy('import');
    setImportMessage(t('settings.importChoosing'));
    try {
      const result = await importJson({
        review: summary => new Promise<boolean>(resolve => {
          if (started !== focus.current || choice.current) { resolve(false); return; }
          choice.current = resolve;
          setPreview(summary);
        }),
        onPhase: (phase) => setImportMessage(t(
          phase === 'choosing' ? 'settings.importChoosing' :
            phase === 'reading' ? 'settings.importReading' : 'settings.importRestoring'
        )),
      });
      if (!result) { setImportMessage(null); return; }
      // Применяем язык и базовую валюту из восстановленных настроек
      const [restoredLang, restoredBase] = await Promise.all([
        getSetting('language'),
        getSetting('base_currency'),
      ]);
      if (restoredLang && LANGUAGES.includes(restoredLang as Language)) {
        setLanguage(restoredLang as Language);
      }
      setBaseCurrency(restoredBase || 'RUB');
      const message = t('settings.imported', { trips: result.trips, expenses: result.expenses });
      setImportMessage(message);
      notify(message);
    } catch (error) {
      const message = error instanceof AccountIdentityMismatchError ? t('account.changedDuringSave') :
        error instanceof Error && error.message === 'IMPORT_WALLET_CHANGED' ? t('backupPreview.changed') :
        error instanceof Error && error.message === 'BACKUP_FILE_READ_FAILED' ? t('settings.importReadFailed') :
          t('settings.importInvalid');
      setImportMessage(message);
      notify(message);
    } finally {
      setBusy(null);
    }
  }

  if (preview) return <BackupPreview review={preview} onChoose={settleReview} />;

  return (
    <Screen title={t('settings.title')}>
      <ScrollView contentContainerStyle={styles.body}>
        {/* Аккаунт и синхронизация (только web PWA) */}
        <AccountSection />
        {Platform.OS === 'web' && <View style={styles.group}>
          <ActionRow icon="chatbubble-ellipses-outline" label={t('feedback.title')}
            onPress={() => setFeedback(true)} last />
        </View>}
        {feedback && <WebFeedback onClose={() => setFeedback(false)} />}

        {/* Язык */}
        <View style={styles.section}>
          <Text style={styles.label}>{t('settings.language')}</Text>
          <View style={styles.chipRow}>
            {LANGUAGES.map((l) => (
              <Chip
                key={l}
                label={LANGUAGE_LABELS[l]}
                active={i18n.language === l}
                onPress={() => changeLang(l)}
              />
            ))}
          </View>
        </View>

        {/* Тема оформления */}
        <View style={styles.section}>
          <Text style={styles.label}>{t('settings.theme')}</Text>
          <View style={styles.chipRow}>
            {THEME_MODES.map((m) => (
              <Chip
                key={m}
                label={t(`settings.theme_${m}`)}
                active={mode === m}
                onPress={() => setMode(m)}
              />
            ))}
          </View>
        </View>

        {/* Базовая валюта по умолчанию */}
        <View style={styles.section}>
          <Text style={styles.label}>{t('settings.baseCurrency')}</Text>
          <CurrencyPicker value={baseCurrency} onChange={changeBaseCurrency} />
        </View>

        {Platform.OS === 'web' && <Text style={styles.heading}>{t('settings.tools')}</Text>}
        <View style={styles.group}>
          <ActionRow
            icon="pricetags-outline"
            label={t('settings.categories')}
            onPress={() => router.push('/categories')}
          />
          <ActionRow
            icon="bookmark-outline"
            label={t('templates.manage')}
            onPress={() => router.push('/templates')}
          />
          <ActionRow
            icon="calculator-outline"
            label={t('converter.title')}
            onPress={() => router.push('/converter')}
          />
          <ActionRow
            icon="create-outline"
            label={t('rates.manage')}
            onPress={() => router.push('/rates')}
          />
          <ActionRow
            icon="refresh-outline"
            label={t('settings.refreshRates')}
            subtitle={
              lastUpdate
                ? `${t('settings.ratesUpdatedAt')}: ${formatDay(lastUpdate, i18n.language)}`
                : undefined
            }
            last
            loading={busy === 'rates'}
            onPress={refreshRates}
          />
        </View>
        {Platform.OS === 'web' && <Text style={styles.heading}>{t('settings.files')}</Text>}
        <View style={styles.group}>
          <ActionRow
            icon="document-text-outline"
            label={`${t('settings.export')} (CSV)`}
            loading={busy === 'csv'}
            onPress={() => runExport('csv')}
          />
          <ActionRow
            icon="archive-outline"
            label={`${t('settings.export')} (JSON)`}
            loading={busy === 'json'}
            onPress={() => runExport('json')}
          />
          <ActionRow
            icon="cloud-upload-outline"
            label={t('settings.import')}
            loading={busy === 'import'}
            onPress={runImport}
            last
          />
        </View>

        {importMessage ? (
          <Text testID="backup-import-status" accessibilityLiveRegion="polite" style={styles.actionSub}>
            {importMessage}
          </Text>
        ) : null}
        {Platform.OS !== 'web' && <Text style={styles.footer}>TripPocket · сборка 20</Text>}
      </ScrollView>
    </Screen>
  );
}

function Chip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} onPress={onPress}
      style={[styles.chip, active && styles.chipActive]}>
      <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
    </Pressable>
  );
}

function ActionRow({
  icon,
  label,
  subtitle,
  onPress,
  loading,
  last,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  subtitle?: string;
  onPress: () => void | Promise<void>;
  loading?: boolean;
  last?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole={Platform.OS === 'web' ? 'button' : undefined}
      accessibilityLabel={Platform.OS === 'web' && !subtitle ? label : undefined}
      disabled={loading}
      style={[styles.actionRow, !last && styles.actionRowBorder]}
    >
      {Platform.OS === 'web' ?
        <View style={styles.icon}><Ionicons name={icon} size={19} color={colors.primary} /></View> :
        <Ionicons name={icon} size={20} color={colors.textMuted} />}
      <View style={styles.actionTextWrap}>
        <Text style={styles.actionLabel}>{label}</Text>
        {subtitle ? <Text style={styles.actionSub}>{subtitle}</Text> : null}
      </View>
      <Ionicons
        name={loading ? 'hourglass-outline' : 'chevron-forward'}
        size={18}
        color={colors.textFaint}
      />
    </Pressable>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  body: {
    padding: spacing.lg, gap: spacing.xl,
    ...(Platform.OS === 'web' ? { maxWidth: 560, width: '100%', alignSelf: 'center' } as const : {}),
  },
  heading: { color: colors.text, fontSize: 17, fontWeight: '600', letterSpacing: -0.4, marginBottom: -14 },
  icon: { width: 32, height: 32, borderRadius: 11, backgroundColor: colors.primaryMuted, alignItems: 'center', justifyContent: 'center' },
  section: { gap: spacing.sm },
  label: { fontSize: fontSize.sm, color: colors.textMuted },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    ...(Platform.OS === 'web' ? { minHeight: 40, flexGrow: 1, alignItems: 'center', justifyContent: 'center' } as const : {}),
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipActive: { backgroundColor: colors.primaryMuted, borderColor: colors.primary },
  chipText: { fontSize: Platform.OS === 'web' ? 14 : fontSize.md, color: colors.text, fontWeight: fontWeight.medium },
  chipTextActive: { color: colors.primary, fontWeight: fontWeight.semibold },
  group: {
    backgroundColor: colors.surface,
    borderRadius: Platform.OS === 'web' ? 22 : radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  actionRowBorder: { borderBottomWidth: 1, borderBottomColor: colors.border },
  actionTextWrap: { flex: 1 },
  actionLabel: { fontSize: fontSize.md, color: colors.text },
  actionSub: { fontSize: fontSize.xs, color: colors.textFaint, marginTop: 1 },
  footer: {
    textAlign: 'center',
    color: colors.textFaint,
    fontSize: fontSize.xs,
    marginTop: spacing.md,
  },
});
