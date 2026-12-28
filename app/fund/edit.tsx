import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Button } from '../../src/components/Button';
import { DateField } from '../../src/components/DateField';
import { ModalHeader } from '../../src/components/ModalHeader';
import { TextField } from '../../src/components/TextField';
import { optionalAmount } from '../../src/lib/calc';
import { useFund } from '../../src/hooks/data';
import { createFund, deleteEmptyFund, deleteFund, FundUnavailableError, updateFund } from '../../src/repositories/fundsRepo';
import { confirmAction, notify } from '../../src/components/feedback';
import {
  assertWriteIdentity,
  captureWriteIdentity,
} from '../../src/services/accountGuard';
import { AccountIdentityMismatchError } from '../../src/sync/identity';
import { Colors, spacing } from '../../src/theme';
import { useTheme } from '../../src/theme/ThemeProvider';

/** Создание копилки или правка существующей (параметр id). */
export default function EditFundScreen() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const [name, setName] = useState('');
  const [budget, setBudget] = useState('');
  const [goal, setGoal] = useState('');
  const [targetDate, setTargetDate] = useState<number | null>(null);
  const [dateValid, setDateValid] = useState(true);
  const [saving, setSaving] = useState(false);
  const { fund, entries, loading, reload } = useFund(id);
  const initialized = useRef<string | null>(null);

  useEffect(() => {
    // A background sync can refresh the archive flag while the user is typing.
    if (!fund || fund.id !== id || initialized.current === id) return;
    initialized.current = id;
    setName(fund.name);
    setBudget(fund.budget != null ? String(fund.budget) : '');
    setGoal(fund.goal != null ? String(fund.goal) : '');
    setTargetDate(fund.target_date);
  }, [id, fund]);

  const unavailable = !!id && (!fund || fund.id !== id || !!fund.is_archived);
  const parsedBudget = optionalAmount(budget);
  const parsedGoal = optionalAmount(goal);
  const canSave = !unavailable && dateValid && !parsedBudget.invalid && !parsedGoal.invalid
    && name.trim().length > 0 && !saving;
  const canDelete = !!id && !unavailable && (Platform.OS !== 'web' || !entries.length);

  async function reportError(error: unknown) {
    if (error instanceof AccountIdentityMismatchError) notify(t('account.changedDuringSave'));
    else if (error instanceof FundUnavailableError) {
      notify(t('funds.unavailable'));
      await reload();
    } else notify(t('common.error'), error instanceof Error ? error.message : String(error));
  }

  async function onSave() {
    if (!canSave) return;
    const identity = captureWriteIdentity();
    setSaving(true);
    try {
      const values = {
        name,
        budget: parsedBudget.value,
        goal: parsedGoal.value,
        targetDate,
      };
      assertWriteIdentity(identity);
      if (id) await updateFund(id, values);
      else await createFund(values);
      router.back();
    } catch (error) {
      await reportError(error);
    } finally {
      setSaving(false);
    }
  }

  async function onDelete() {
    if (!id || saving || !canDelete) return;
    const identity = captureWriteIdentity();
    const ok = await confirmAction({
      title: name,
      message: t(Platform.OS === 'web' ? 'funds.deleteEmptyConfirm' : 'funds.deleteConfirm'),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    setSaving(true);
    try {
      assertWriteIdentity(identity);
      if (Platform.OS === 'web') await deleteEmptyFund(id);
      else await deleteFund(id);
      assertWriteIdentity(identity);
      router.dismissAll();
    } catch (error) {
      await reportError(error);
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={styles.container}>
      <ModalHeader
        title={id ? t('funds.editFund') : t('funds.new')}
        onClose={() => router.back()}
      />
      {unavailable ? <Text style={{ color: colors.textMuted, padding: spacing.lg }}>
        {t(loading ? 'common.loading' : 'funds.unavailable')}
      </Text> : <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {Platform.OS === 'web' && !id && <View style={styles.intro}>
          <View style={styles.introIcon}><Ionicons name="leaf-outline" size={27} color={colors.primary} /></View>
          <Text style={styles.introText}>{t('guide.fundForm')}</Text>
        </View>}
        <TextField
          label={t('funds.name')}
          placeholder={t('funds.namePlaceholder')}
          value={name}
          onChangeText={setName}
          autoFocus={!id}
        />
        <TextField
          label={t(Platform.OS === 'web' ? 'guide.fullGoal' : 'funds.budget')}
          placeholder="2000000"
          value={budget}
          onChangeText={setBudget}
          error={parsedBudget.invalid ? t('common.optionalAmountError') : undefined}
          keyboardType="decimal-pad"
        />
        <TextField
          label={t(Platform.OS === 'web' ? 'guide.personalGoal' : 'funds.goal')}
          placeholder="1500000"
          value={goal}
          onChangeText={setGoal}
          error={parsedGoal.invalid ? t('common.optionalAmountError') : undefined}
          keyboardType="decimal-pad"
        />
        <DateField
          label={t('funds.targetDate')}
          value={targetDate}
          onValidityChange={setDateValid}
          onChange={setTargetDate}
          locale={i18n.language}
        />
        <Button
          title={t('common.save')}
          onPress={onSave}
          disabled={!canSave}
          loading={saving}
          style={{ marginTop: spacing.sm }}
        />
        {canDelete && <Button title={t('common.delete')} variant="danger" onPress={onDelete} disabled={saving} />}
        {id && !canDelete && <Text style={{ color: colors.textMuted }}>{t('funds.historyHint')}</Text>}
      </ScrollView>}
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  body: {
    padding: spacing.lg,
    gap: spacing.lg,
    ...(Platform.OS === 'web' ? { width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 6, paddingBottom: 40, gap: 23 } : {}),
  },
  intro: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 3, paddingVertical: 16, paddingHorizontal: 15, borderRadius: 20, backgroundColor: colors.primaryMuted },
  introIcon: { width: 43, height: 43, alignItems: 'center', justifyContent: 'center' },
  introText: { flex: 1, fontSize: 13, lineHeight: 21, color: colors.primary },
});
