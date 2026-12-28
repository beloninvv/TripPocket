import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { FundPersonalShare } from '../../src/components/FundPersonalShare';
import { Button } from '../../src/components/Button';
import { DateField } from '../../src/components/DateField';
import { ModalHeader } from '../../src/components/ModalHeader';
import { TextField } from '../../src/components/TextField';
import type { FundEntryType, FundRow, FundSource } from '../../src/db/types';
import { evalExpression } from '../../src/lib/calc';
import { formatAmount } from '../../src/lib/currencies';
import { FUND_SOURCES, parsePersonalShare } from '../../src/lib/fund';
import {
  addFundEntry,
  deleteFundEntry,
  FundUnavailableError,
  getFundEntry,
  getFund,
  updateFundEntry,
} from '../../src/repositories/fundsRepo';
import { confirmAction, notify } from '../../src/components/feedback';
import {
  assertWriteIdentity,
  captureWriteIdentity,
} from '../../src/services/accountGuard';
import { AccountIdentityMismatchError } from '../../src/sync/identity';
import { Colors, fontSize, fontWeight, radius, spacing } from '../../src/theme';
import { useTheme } from '../../src/theme/ThemeProvider';

/** Новая запись копилки (fundId + type) или правка существующей (entryId). */
export default function FundEntryScreen() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const params = useLocalSearchParams<{
    fundId: string;
    entryId?: string;
    type?: FundEntryType;
    return?: string;
  }>();
  const { fundId, entryId } = params;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const newReturn = !entryId && params.return === '1';
  const [type, setType] = useState<FundEntryType>(newReturn ? 'expense' : params.type ?? 'deposit');
  const [amount, setAmount] = useState('');
  const [personalAmount, setPersonalAmount] = useState('');
  const [isReturn, setIsReturn] = useState(newReturn);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const saveLock = useRef(false);
  const [source, setSource] = useState<FundSource | null>(
    !newReturn && params.type === 'expense' ? null : 'me'
  );
  const [note, setNote] = useState('');
  const [spentAt, setSpentAt] = useState<number | null>(null); // null = «Сейчас»
  const [dateValid, setDateValid] = useState(true);
  const [saving, setSaving] = useState(false);
  const [fund, setFund] = useState<FundRow | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadFailed(false);
    setUnavailable(false);
    const identity = captureWriteIdentity();
    Promise.all([getFund(fundId), entryId ? getFundEntry(entryId) : Promise.resolve(null)])
      .then(([value, entry]) => {
        if (!active) return;
        assertWriteIdentity(identity);
        if (!value || (entryId && (!entry || entry.fund_id !== fundId))) throw new Error(t('payment.loadFailed'));
        if (value.is_archived) { setUnavailable(true); return; }
        setFund(value);
        if (entry) {
          setType(entry.type);
          setAmount(String(entry.amount));
          setSource(entry.source);
          setIsReturn(entry.is_return === 1);
          const share = entry.personal_amount ?? (entry.source === 'me' ? entry.amount : entry.source ? 0 : null);
          setPersonalAmount(share == null ? '' : String(share));
          setNote(entry.note ?? '');
          setSpentAt(entry.spent_at);
        }
      }).catch(() => { if (active) setLoadFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [fundId, entryId]);

  function pickType(next: FundEntryType) {
    setType(next);
    setIsReturn(false);
    setPersonalAmount('');
    // Для покупки личная доля всегда указывается явно.
    setSource(next === 'deposit' ? 'me' : null);
  }

  const computed = evalExpression(amount);
  const amountValue = computed != null && computed > 0 ? computed : null;
  const share = amountValue == null ? null : parsePersonalShare(personalAmount, amountValue);
  const canSave = !unavailable && dateValid && amountValue != null && !saving && !loading && !loadFailed && !!fund
    && (type === 'deposit' || isReturn || share != null);
  const sources: FundSource[] = FUND_SOURCES;

  async function onSave() {
    if (saveLock.current || !canSave || amountValue == null) return;
    saveLock.current = true;
    const identity = captureWriteIdentity();
    setSaving(true);
    try {
      const data = {
        fundId,
        type,
        amount: amountValue,
        source: type === 'deposit' ? source : isReturn || share === amountValue ? 'me' as const : share === 0 && source !== 'me' ? source : null,
        personalAmount: type === 'expense' && !isReturn ? share : null,
        isReturn: type === 'expense' && isReturn,
        note: note.trim() || null,
        spentAt: spentAt ?? Date.now(),
      };
      assertWriteIdentity(identity);
      if (entryId) await updateFundEntry(entryId, data);
      else await addFundEntry(data);
      router.back();
    } catch (error) {
      if (error instanceof AccountIdentityMismatchError) {
        notify(t('account.changedDuringSave'));
      } else if (error instanceof FundUnavailableError) {
        setUnavailable(true);
      } else {
        notify(t('common.error'), error instanceof Error && error.message === 'RETURN_LIMIT'
          ? t('payment.returnLimit') : error instanceof Error ? error.message : String(error));
      }
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  async function onDelete() {
    if (!entryId || saveLock.current || loading || loadFailed || unavailable) return;
    const identity = captureWriteIdentity();
    const ok = await confirmAction({
      message: t('expenses.deleteConfirm'),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok || saveLock.current) return;
    saveLock.current = true;
    setSaving(true);
    try {
      assertWriteIdentity(identity);
      await deleteFundEntry(entryId);
      router.back();
    } catch (error) {
      if (error instanceof FundUnavailableError) setUnavailable(true);
      else notify(t('common.error'), error instanceof Error ? error.message : String(error));
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  const amountField = <TextInput
    editable={!loading && !saving && !loadFailed}
    value={amount}
    onChangeText={setAmount}
    placeholder="0"
    placeholderTextColor={colors.textFaint}
    keyboardType="numbers-and-punctuation"
    accessibilityLabel={Platform.OS === 'web' ? t('common.amount') : undefined}
    style={styles.amountInput}
    autoFocus={!entryId}
  />;

  return (
    <View style={styles.container}>
      <ModalHeader
        title={entryId ? t('common.edit') : t('funds.newEntry')}
        onClose={() => router.back()}
      />
      {unavailable ? <View style={styles.body}>
        <Text accessibilityRole="alert" style={{ color: colors.textMuted }}>{t('funds.unavailable')}</Text>
        <Button title={t('funds.openFund')} onPress={() => router.replace({ pathname: '/fund/[id]', params: { id: fundId } })} />
      </View> : <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {loading && <Text style={{ color: colors.textMuted }}>{t('common.loading')}</Text>}
        {loadFailed && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{t('payment.loadFailed')}</Text>}
        {fund && <View style={styles.fundContext}>
          <View style={styles.fundIcon}><Ionicons name="leaf-outline" size={20} color={colors.primary} /></View>
          <Text style={styles.fundName}>{type === 'expense' && !isReturn ? `${t('payment.major')} → ${fund.name}` : fund.name}</Text>
          <Text style={styles.currency}>{fund.currency}</Text>
        </View>}
        <View style={styles.typeRow}>
          {(['deposit', 'expense', 'return'] as const).map((tp) => (
            <Pressable
              key={tp}
              style={[styles.typeBtn, (tp === 'return' ? isReturn : type === tp && !isReturn) && styles.typeBtnActive]}
              disabled={loading || saving || loadFailed}
              onPress={() => tp === 'return' ? (setType('expense'), setIsReturn(true), setSource('me')) : pickType(tp)}
              accessibilityRole="button"
              accessibilityLabel={t(tp === 'deposit' ? 'funds.deposit' : tp === 'return' ? 'payment.return' : 'payment.purchase')}
              accessibilityState={{ selected: tp === 'return' ? isReturn : type === tp && !isReturn, disabled: loading || saving || loadFailed }}
            >
              {Platform.OS === 'web' && <Ionicons name={tp === 'deposit' ? 'add' : 'remove'} size={18} color={(tp === 'return' ? isReturn : type === tp && !isReturn) ? colors.primary : colors.textMuted} />}
              <Text style={[styles.typeText, (tp === 'return' ? isReturn : type === tp && !isReturn) && styles.typeTextActive]}>
                {t(tp === 'deposit' ? 'funds.deposit' : tp === 'return' ? 'payment.return' : 'payment.purchase')}
              </Text>
            </Pressable>
          ))}
        </View>

        {Platform.OS === 'web' ? <View style={styles.amountBlock}>
          <Text style={styles.amountLabel}>{t('common.amount')}</Text>
          {amountField}
          {fund && <Text style={styles.amountCurrency}>{fund.currency}</Text>}
        </View> : amountField}

        {type === 'deposit' ? <View style={styles.section}>
          <Text style={styles.label}>{t('funds.whose')}</Text>
          <View style={styles.chipRow}>
            {sources.map((s) => (
              <Pressable
                key={s ?? 'common'}
                style={[styles.chip, source === s && styles.chipActive]}
                disabled={loading || saving || loadFailed}
                onPress={() => setSource(s)}
                accessibilityRole="button"
                accessibilityState={{ selected: source === s, disabled: loading || saving || loadFailed }}
              >
                {Platform.OS === 'web' && <Ionicons name={s === 'me' ? 'person-outline' : 'people-outline'} size={15} color={source === s ? colors.primary : colors.textMuted} />}
                <Text style={[styles.chipText, source === s && styles.chipTextActive]}>
                  {t(`funds.source_${s ?? 'common'}`)}
                </Text>
              </Pressable>
            ))}
          </View>
          {Platform.OS === 'web' && !entryId && fund && amountValue != null &&
            <Text accessibilityLiveRegion="polite" style={{ color: colors.textMuted, fontSize: 14, lineHeight: 21 }}>
              {t(source === 'me' ? 'guide.depositMine' : 'guide.depositOther', { amount: formatAmount(amountValue, fund.currency) })}
            </Text>}
        </View> : isReturn ? <Text style={{ color: colors.textMuted, fontSize: 14, lineHeight: 21 }}>
          {t(Platform.OS === 'web' && !entryId ? 'guide.returnHint' : 'payment.returnHint')}
        </Text> : <FundPersonalShare
          amount={amountValue} currency={fund?.currency ?? ''} value={personalAmount} onChange={setPersonalAmount} editing={!!entryId}
          disabled={loading || saving || loadFailed} />}

        <TextField
          label={t(type === 'deposit' ? 'common.note' : 'funds.whatFor')}
          placeholder={t(type === 'deposit' ? 'funds.depositPlaceholder' : 'funds.spendPlaceholder')}
          value={note}
          onChangeText={setNote}
          editable={!loading && !saving && !loadFailed}
        />

        <DateField
          label={t('common.dateTime')}
          mode="datetime"
          value={spentAt}
          onValidityChange={setDateValid}
          onChange={(value) => { if (!loading && !saving && !loadFailed) setSpentAt(value); }}
          nullLabel={t('common.now')}
          locale={i18n.language}
        />

        <Button
          title={t('common.save')}
          onPress={onSave}
          disabled={!canSave}
          loading={saving}
          style={{ marginTop: spacing.sm }}
        />
        {entryId ? (
          <Button title={t('common.delete')} variant="danger" onPress={onDelete} disabled={loading || saving || loadFailed} />
        ) : null}
      </ScrollView>}
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  body: {
    padding: spacing.lg,
    gap: spacing.lg,
    ...(Platform.OS === 'web' ? { width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 4, paddingBottom: 40, gap: 23 } : {}),
  },
  fundContext: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 14, borderBottomWidth: 1, borderBottomColor: colors.border },
  fundIcon: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: colors.primaryMuted },
  fundName: { flex: 1, color: colors.text, fontSize: 14, fontWeight: '500', lineHeight: 21 },
  currency: { color: colors.textMuted, fontSize: 11, letterSpacing: 1 },
  amountBlock: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border, paddingBottom: 24 },
  amountLabel: { textAlign: 'center', color: colors.textMuted, fontSize: 12, marginBottom: 4 },
  amountCurrency: { textAlign: 'center', color: colors.primary, fontSize: 12, letterSpacing: 1, marginTop: 1 },
  typeRow: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 3,
    ...(Platform.OS === 'web' ? { borderRadius: 28, padding: 4, backgroundColor: colors.surfaceAlt, borderWidth: 0 } : {}),
  },
  typeBtn: {
    flex: 1,
    paddingVertical: spacing.sm,
    borderRadius: radius.md - 3,
    alignItems: 'center',
    ...(Platform.OS === 'web' ? { minHeight: 43, flexDirection: 'row', justifyContent: 'center', gap: 5, borderRadius: 24, paddingHorizontal: 5 } : {}),
  },
  typeBtnActive: { backgroundColor: Platform.OS === 'web' ? colors.background : colors.primaryMuted },
  typeText: { fontSize: Platform.OS === 'web' ? 14 : fontSize.md, color: colors.textMuted, fontWeight: fontWeight.medium },
  typeTextActive: { color: colors.primary, fontWeight: fontWeight.semibold },
  amountInput: {
    fontSize: fontSize.xxl,
    fontWeight: fontWeight.bold,
    color: colors.text,
    textAlign: 'center',
    paddingVertical: spacing.md,
    ...(Platform.OS === 'web' ? { fontSize: 44, fontWeight: '500', letterSpacing: -2, minHeight: 76, width: '100%' } : {}),
  },
  section: { gap: Platform.OS === 'web' ? 11 : spacing.sm },
  label: { fontSize: Platform.OS === 'web' ? 12 : fontSize.sm, color: colors.textMuted },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    ...(Platform.OS === 'web' ? { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 9, backgroundColor: colors.background } : {}),
  },
  chipActive: { backgroundColor: colors.primaryMuted, borderColor: colors.primary },
  chipText: { fontSize: Platform.OS === 'web' ? 12 : fontSize.sm, color: colors.text, fontWeight: fontWeight.medium },
  chipTextActive: { color: colors.primary, fontWeight: fontWeight.semibold },
});
