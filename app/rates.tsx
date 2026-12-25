import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Button } from '../src/components/Button';
import { CurrencyPicker } from '../src/components/CurrencyPicker';
import { ModalHeader } from '../src/components/ModalHeader';
import { TextField } from '../src/components/TextField';
import { ToolCurrency, ToolEmpty, ToolField, ToolIcon, WebToolPage } from '../src/components/WebToolsUI';
import { useActiveTrip } from '../src/hooks/data';
import type { RateRow } from '../src/db/types';
import { evalExpression } from '../src/lib/calc';
import { currencySymbol } from '../src/lib/currencies';
import { repriceTransactions } from '../src/repositories/transactionsRepo';
import {
  clearManualRate,
  getAllManualRates,
  getRate,
  setManualRate,
} from '../src/repositories/ratesRepo';
import { getSetting } from '../src/repositories/settingsRepo';
import { fetchAndCacheRates } from '../src/services/currency';
import { confirmAction, notify } from '../src/components/feedback';
import {
  assertWriteIdentity,
  captureWriteIdentity,
} from '../src/services/accountGuard';
import { AccountIdentityMismatchError } from '../src/sync/identity';
import { Colors, fontSize, fontWeight, radius, spacing } from '../src/theme';
import { useTheme } from '../src/theme/ThemeProvider';

/** Компактный вид курса: 4 значащих цифры без хвостовых нулей. */
function formatRate(rate: number): string {
  return String(Number(rate.toPrecision(4)));
}

/** «1 EUR = 105 ₽» — единицей делаем более дорогую валюту, чтобы не было 0.0095. */
function pairLabel(base: string, currency: string, rate: number): string {
  if (rate >= 1) return `1 ${currency} = ${formatRate(rate)} ${currencySymbol(base)}`;
  return `1 ${base} = ${formatRate(1 / rate)} ${currencySymbol(currency)}`;
}

/** Из двух зеркальных строк пары оставляет одну (для списка). */
function dedupePairs(rows: RateRow[]): RateRow[] {
  const seen = new Set<string>();
  const out: RateRow[] = [];
  for (const row of rows) {
    const key = [row.base, row.currency].sort().join('/');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

export default function ManualRatesScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { trip } = useActiveTrip();

  const [paidCur, setPaidCur] = useState(''); // что отдал (обычно домашняя валюта)
  const [gotCur, setGotCur] = useState(''); // что получил (валюта страны)
  const [paid, setPaid] = useState('');
  const [got, setGot] = useState('');
  const [currentRate, setCurrentRate] = useState<RateRow | null>(null);
  const [manualRates, setManualRates] = useState<RateRow[]>([]);
  const [saving, setSaving] = useState(false);

  // Отдал — домашняя валюта из настроек; получил — базовая валюта поездки
  useEffect(() => {
    getSetting('base_currency').then((home) => {
      const from = home || 'RUB';
      setPaidCur(from);
      const to = trip?.base_currency && trip.base_currency !== from ? trip.base_currency : null;
      setGotCur(to ?? (from === 'USD' ? 'EUR' : 'USD'));
    });
  }, [trip?.base_currency]);

  const reload = useCallback(async () => {
    setManualRates(dedupePairs(await getAllManualRates()));
    setCurrentRate(
      paidCur && gotCur && paidCur !== gotCur ? await getRate(paidCur, gotCur) : null
    );
  }, [paidCur, gotCur]);

  useEffect(() => {
    reload();
  }, [reload]);

  const paidValue = evalExpression(paid);
  const gotValue = evalExpression(got);
  // Курс полученной валюты в отданной: 1 gotCur = rate paidCur
  const rate =
    paidValue != null && paidValue > 0 && gotValue != null && gotValue > 0
      ? paidValue / gotValue
      : null;
  const canSave = !!paidCur && !!gotCur && paidCur !== gotCur && rate != null && !saving;

  async function onSave() {
    if (rate == null) return;
    const identity = captureWriteIdentity();
    setSaving(true);
    try {
      // Пара в обе стороны: работает при любой базовой валюте поездки
      assertWriteIdentity(identity);
      await setManualRate(paidCur, gotCur, rate);
      assertWriteIdentity(identity);
      await setManualRate(gotCur, paidCur, 1 / rate);
      setPaid('');
      setGot('');
      await reload();
      const pair = `${gotCur} ↔ ${paidCur}`;
      const recalc = await confirmAction({
        title: t('rates.savedTitle'),
        message: t('rates.recalcAsk', { pair }),
        confirmLabel: t('rates.recalcYes'),
        cancelLabel: t('rates.recalcNo'),
      });
      if (recalc) {
        assertWriteIdentity(identity);
        const home = (await getSetting('base_currency')) || 'RUB';
        // The account can change while rates are fetched; fetchAndCacheRates
        // checks its own identity before caching.
        assertWriteIdentity(identity);
        const n1 = await repriceTransactions(paidCur, gotCur, rate, home);
        assertWriteIdentity(identity);
        const n2 = await repriceTransactions(gotCur, paidCur, 1 / rate, home);
        notify(t('rates.recalcDone', { count: n1 + n2 }));
      }
    } catch (error) {
      if (error instanceof AccountIdentityMismatchError) {
        notify(t('account.changedDuringSave'));
      } else {
        notify(t('common.error'), error instanceof Error ? error.message : String(error));
      }
    } finally {
      setSaving(false);
    }
  }

  async function onRemove(row: RateRow) {
    const pair = `${row.currency} ↔ ${row.base}`;
    const ok = await confirmAction({
      message: t('rates.removeConfirm', { pair }),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    const identity = captureWriteIdentity();
    try {
      assertWriteIdentity(identity);
      await clearManualRate(row.base, row.currency);
      // Возвращаем авто-курсы из API (офлайн — подтянутся позже)
      fetchAndCacheRates(row.base).catch(() => {});
      fetchAndCacheRates(row.currency).catch(() => {});
      await reload();
    } catch (error) {
      notify(t('common.error'), error instanceof Error ? error.message : String(error));
    }
  }

  if (!paidCur) return <View style={styles.container} />;

  if (Platform.OS === 'web') return (
    <WebToolPage title={t('rates.title')} onClose={() => router.back()}>
      <p className="tools-intro">{t('rates.hint')}</p>
      <form className="tools-card" onSubmit={(event) => { event.preventDefault(); if (canSave) void onSave(); }}>
        <div className="tools-form-title">
          <ToolIcon name="swap-horizontal-outline" />
          <h2>{t('rates.new')}</h2>
        </div>
        <div className="tools-grid">
          <div className="tools-field-group">
            <ToolField label={`${t('rates.paid')} (${paidCur})`} placeholder="0"
              value={paid} onChange={setPaid} numeric />
            <ToolCurrency label={t('rates.paidCurrency')} value={paidCur} onChange={setPaidCur} />
          </div>
          <div className="tools-field-group">
            <ToolField label={`${t('rates.got')} (${gotCur})`} placeholder="0"
              value={got} onChange={setGot} numeric />
            <ToolCurrency label={t('rates.gotCurrency')} value={gotCur} onChange={setGotCur} />
          </div>
        </div>
        {paidCur === gotCur ? <p className="tools-warning" role="status">{t('rates.sameCurrency')}</p> : <>
          <div className="tools-result tools-result-compact" aria-live="polite">
            <span className="tools-result-label">{t('rates.yours')}</span>
            <strong className="tools-result-value">{rate != null ? pairLabel(paidCur, gotCur, rate) : '—'}</strong>
            {currentRate && <span className="tools-result-note">
              {t('rates.current')}: {pairLabel(paidCur, gotCur, currentRate.rate)}
              {currentRate.manual === 1 ? ` · ${t('rates.yours')}` : ''}
            </span>}
          </div>
          <button className="tools-primary" type="submit" disabled={!canSave} aria-busy={saving}>
            {saving ? t('common.loading') : t('rates.saveRate')}
          </button>
        </>}
      </form>
      <div className="tools-section-head">
        <h2>{t('rates.saved')}</h2><span className="tools-count">{manualRates.length}</span>
      </div>
      {manualRates.length === 0 ? <ToolEmpty icon="swap-horizontal-outline">{t('rates.empty')}</ToolEmpty> :
        <div className="tools-list" role="list">
          {manualRates.map((row) => <div className="tools-item" role="listitem" key={`${row.base}/${row.currency}`}>
            <ToolIcon name="swap-horizontal-outline" />
            <div className="tools-item-body">
              <span className="tools-item-name">{row.currency} <span aria-hidden="true">↔</span> {row.base}</span>
              <span className="tools-item-sub">{pairLabel(row.base, row.currency, row.rate)}</span>
            </div>
            <button className="tools-delete" aria-label={`${t('common.delete')} · ${row.currency} / ${row.base}`}
              onClick={() => void onRemove(row)}>
              <Ionicons name="trash-outline" size={18} color="currentColor" />
            </button>
          </div>)}
        </div>}
    </WebToolPage>
  );

  return (
    <View style={styles.container}>
      <ModalHeader title={t('rates.title')} onClose={() => router.back()} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text style={styles.hint}>{t('rates.hint')}</Text>

        <View style={styles.row}>
          <View style={styles.flex}>
            <TextField
              label={`${t('rates.paid')} (${paidCur})`}
              placeholder="0"
              value={paid}
              onChangeText={setPaid}
              keyboardType="numbers-and-punctuation"
            />
          </View>
          <View style={styles.flex}>
            <TextField
              label={`${t('rates.got')} (${gotCur})`}
              placeholder="0"
              value={got}
              onChangeText={setGot}
              keyboardType="numbers-and-punctuation"
            />
          </View>
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>{t('rates.paidCurrency')}</Text>
          <CurrencyPicker value={paidCur} onChange={setPaidCur} />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>{t('rates.gotCurrency')}</Text>
          <CurrencyPicker value={gotCur} onChange={setGotCur} />
        </View>

        {paidCur === gotCur ? (
          <Text style={styles.warn}>{t('rates.sameCurrency')}</Text>
        ) : (
          <>
            <View style={styles.rateBox}>
              <Text style={styles.rateValue}>
                {rate != null ? pairLabel(paidCur, gotCur, rate) : '—'}
              </Text>
              {currentRate ? (
                <Text style={styles.rateNow}>
                  {t('rates.current')}: {pairLabel(paidCur, gotCur, currentRate.rate)}
                  {currentRate.manual === 1 ? ` · ${t('rates.yours')}` : ''}
                </Text>
              ) : null}
            </View>

            <Button
              title={t('rates.saveRate')}
              onPress={onSave}
              disabled={!canSave}
              loading={saving}
            />
          </>
        )}

        <View style={styles.section}>
          <Text style={styles.label}>{t('rates.saved')}</Text>
          {manualRates.length === 0 ? (
            <Text style={styles.hint}>{t('rates.empty')}</Text>
          ) : (
            <View style={styles.group}>
              {manualRates.map((row, i) => (
                <View
                  key={`${row.base}/${row.currency}`}
                  style={[styles.rateRow, i < manualRates.length - 1 && styles.rateRowBorder]}
                >
                  <Text style={styles.rateRowText}>
                    {pairLabel(row.base, row.currency, row.rate)}
                  </Text>
                  <Pressable hitSlop={8} onPress={() => onRemove(row)}>
                    <Ionicons name="close-circle-outline" size={20} color={colors.textFaint} />
                  </Pressable>
                </View>
              ))}
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  body: { padding: spacing.lg, gap: spacing.lg },
  flex: { flex: 1 },
  field: { gap: spacing.sm },
  section: { gap: spacing.sm, marginTop: spacing.sm },
  label: { fontSize: fontSize.sm, color: colors.textMuted },
  hint: { fontSize: fontSize.sm, color: colors.textFaint, lineHeight: 18 },
  warn: { fontSize: fontSize.sm, color: colors.textMuted },
  row: { flexDirection: 'row', gap: spacing.md },
  rateBox: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    alignItems: 'center',
    gap: spacing.xs,
  },
  rateValue: { fontSize: fontSize.lg, fontWeight: fontWeight.bold, color: colors.text },
  rateNow: { fontSize: fontSize.xs, color: colors.textFaint },
  group: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  rateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  rateRowBorder: { borderBottomWidth: 1, borderBottomColor: colors.border },
  rateRowText: { fontSize: fontSize.md, color: colors.text },
});
