import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { formatAmount } from '../lib/currencies';
import { formatMonth } from '../lib/date';
import type { BackupReview } from '../services/backupReview';
import { exportJson } from '../services/export';
import { useTheme } from '../theme/ThemeProvider';
import { Screen } from './Screen';

type Props = { review: BackupReview; onChoose: (approved: boolean) => void };

export function BackupPreview({ review, onChoose }: Props) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [checked, setChecked] = useState(false);
  const [copy, setCopy] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const disabled = !checked || copy === 'saving' || review.pending;
  const text = { color: colors.text, fontSize: 16 };
  const muted = { color: colors.textMuted, fontSize: 15, lineHeight: 21 };
  const card = [styles.card, { backgroundColor: colors.surface, borderColor: colors.border }];
  const link = { color: colors.primary, fontSize: 16, fontWeight: '600' as const };

  async function saveCopy() {
    setCopy('saving');
    try {
      await exportJson();
      setCopy('saved');
    } catch { setCopy('error'); }
  }

  return (
    <Screen>
      <ScrollView testID="backup-preview" contentContainerStyle={styles.body}>
        <View style={styles.row}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
            {t('backupPreview.title')}
          </Text>
          <Pressable accessibilityRole="button" testID="backup-cancel" onPress={() => onChoose(false)} style={styles.link}>
            <Text style={link}>{t('common.cancel')}</Text>
          </Pressable>
        </View>
        <Text style={muted}>{t('backupPreview.intro')}</Text>
        <View style={card}>
          <View style={styles.row}>
            <Text style={styles.label} />
            <Text style={[muted, styles.count]}>{t('backupPreview.current')}</Text>
            <Text style={[muted, styles.count]}>{t('backupPreview.file')}</Text>
          </View>
          {(['entries', 'trips', 'funds', 'fundEntries', 'templates'] as const).map(key =>
            <View key={key} style={[styles.row, styles.divider, { borderColor: colors.border }]}>
              <Text style={[text, styles.label]}>{t(`backupPreview.${key}`)}</Text>
              <Text style={[text, styles.count]}>{review.current[key]}</Text>
              <Text style={[text, styles.count, { fontWeight: '600' }]}>{review.incoming[key] ?? t('backupPreview.keep')}</Text>
            </View>
          )}
        </View>
        {review.months.length > 0 && <View style={card}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded }} testID="backup-months"
            onPress={() => setExpanded(!expanded)} style={[styles.row, styles.link]}>
            <Text style={[link, styles.label]}>{t('backupPreview.months', { currency: review.currency })}</Text>
            <Text style={link}>{expanded ? '−' : '+'}</Text>
          </Pressable>
          {expanded && <>
            <Text style={muted}>{t('backupPreview.scope')}</Text>
            {review.months.map(month =>
              <View key={month.month} style={[styles.month, { borderColor: colors.border }]}>
                <Text style={[text, { fontWeight: '600' }]}>{formatMonth(month.month, i18n.language)}</Text>
                {(['expense', 'income', 'saved'] as const).map(key => (
                  <View key={key} style={styles.row}>
                    <Text style={muted}>{t(`backupPreview.${key}`)}</Text>
                    <Text style={[text, styles.money]}>{formatAmount(month[key], review.currency)}</Text>
                  </View>
                ))}
                {month.missing > 0 && <Text style={muted}>{t('backupPreview.incomplete', { n: month.missing })}</Text>}
              </View>
            )}
          </>}
        </View>}
        {review.missingRates > 0 && <Text style={text}>{t('backupPreview.rates', { n: review.missingRates })}</Text>}
        {review.unknownShares > 0 && <Text style={text}>{t('backupPreview.shares', { n: review.unknownShares })}</Text>}
        <View style={card}>
          <Text style={text}>{t(review.pending ? 'backupPreview.pending' : 'backupPreview.warning')}</Text>
          <Pressable accessibilityRole="button" testID="backup-save-copy" disabled={copy === 'saving'}
            onPress={saveCopy} style={styles.link}>
            <Text style={link}>{t('backupPreview.copy')}</Text>
          </Pressable>
          {copy !== 'idle' && <Text accessibilityLiveRegion="polite" style={muted}>{t(`backupPreview.copy_${copy}`)}</Text>}
          {!review.pending && <Pressable testID="backup-acknowledge" accessibilityRole="checkbox"
            accessibilityState={{ checked }} onPress={() => setChecked(!checked)}
            style={[styles.row, styles.divider, { borderColor: colors.border }]}>
            <View style={[styles.tick, { backgroundColor: checked ? colors.primary : colors.surface, borderColor: colors.primary }]}>
              <Text style={{ color: colors.onPrimary }}>{checked ? '✓' : ''}</Text>
            </View>
            <Text style={[text, styles.label]}>{t('backupPreview.acknowledge')}</Text>
          </Pressable>}
        </View>
        {!review.pending && <Pressable testID="backup-confirm" accessibilityRole="button"
          disabled={disabled} accessibilityState={{ disabled }} onPress={() => { if (!disabled) onChoose(true); }}
          style={[styles.button, { backgroundColor: disabled ? colors.surfaceAlt : colors.danger }]}>
          <Text style={[text, { color: disabled ? colors.textMuted : colors.onPrimary, fontWeight: '600' }]}>
            {t('backupPreview.replace')}
          </Text>
        </Pressable>}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: 18, gap: 16, paddingBottom: 38 },
  title: { flex: 1, fontSize: 25, letterSpacing: -0.8, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  card: { padding: 14, gap: 10, borderWidth: StyleSheet.hairlineWidth, borderRadius: 20 },
  label: { flex: 1 },
  count: { width: '27%', textAlign: 'right', fontVariant: ['tabular-nums'] },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10, minHeight: 34 },
  month: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, gap: 7 },
  money: { flexShrink: 1, textAlign: 'right', fontVariant: ['tabular-nums'] },
  tick: { alignItems: 'center', justifyContent: 'center', width: 23, height: 23, borderRadius: 7, borderWidth: 1, marginRight: 6 },
  link: { minHeight: 44, justifyContent: 'center' },
  button: { minHeight: 50, borderRadius: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
});
