import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Button } from '../../src/components/Button';
import { DateField } from '../../src/components/DateField';
import { ModalHeader } from '../../src/components/ModalHeader';
import { TextField } from '../../src/components/TextField';
import { evalExpression } from '../../src/lib/calc';
import { createFund, deleteFund, getFund, updateFund } from '../../src/repositories/fundsRepo';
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
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!id) return;
    getFund(id).then((fund) => {
      if (!fund) return;
      setName(fund.name);
      setBudget(fund.budget != null ? String(fund.budget) : '');
      setGoal(fund.goal != null ? String(fund.goal) : '');
      setTargetDate(fund.target_date);
    });
  }, [id]);

  const canSave = name.trim().length > 0 && !saving;

  async function onSave() {
    if (!canSave) return;
    const identity = captureWriteIdentity();
    setSaving(true);
    try {
      const values = {
        name,
        budget: positive(budget),
        goal: positive(goal),
        targetDate,
      };
      assertWriteIdentity(identity);
      if (id) await updateFund(id, values);
      else await createFund(values);
      router.back();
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

  async function onDelete() {
    if (!id) return;
    const ok = await confirmAction({
      title: name,
      message: t('funds.deleteConfirm'),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    const identity = captureWriteIdentity();
    try {
      assertWriteIdentity(identity);
      await deleteFund(id);
      router.dismissAll();
    } catch (error) {
      notify(t('common.error'), error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <View style={styles.container}>
      <ModalHeader
        title={id ? t('funds.editFund') : t('funds.new')}
        onClose={() => router.back()}
      />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {Platform.OS === 'web' && <View style={styles.intro}>
          <View style={styles.introIcon}><Ionicons name="leaf-outline" size={27} color={colors.primary} /></View>
          <Text style={styles.introText}>{t('funds.emptyHint')}</Text>
        </View>}
        <TextField
          label={t('funds.name')}
          placeholder={t('funds.namePlaceholder')}
          value={name}
          onChangeText={setName}
          autoFocus={!id}
        />
        <TextField
          label={t('funds.budget')}
          placeholder="2000000"
          value={budget}
          onChangeText={setBudget}
          keyboardType="decimal-pad"
        />
        <TextField
          label={t('funds.goal')}
          placeholder="1500000"
          value={goal}
          onChangeText={setGoal}
          keyboardType="decimal-pad"
        />
        <DateField
          label={t('funds.targetDate')}
          value={targetDate}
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
        {id ? <Button title={t('common.delete')} variant="danger" onPress={onDelete} /> : null}
      </ScrollView>
    </View>
  );
}

function positive(raw: string): number | null {
  const n = evalExpression(raw);
  return n != null && n > 0 ? n : null;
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
