import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Button } from '../../src/components/Button';
import { CategoryPicker } from '../../src/components/CategoryPicker';
import { CurrencyPicker } from '../../src/components/CurrencyPicker';
import { DateField } from '../../src/components/DateField';
import { ModalHeader } from '../../src/components/ModalHeader';
import { TextField } from '../../src/components/TextField';
import { useCategories, useSpheres } from '../../src/hooks/data';
import type { PaymentMethod, TransactionType } from '../../src/db/types';
import {
  deleteTransaction,
  getTransaction,
  updateTransaction,
} from '../../src/repositories/transactionsRepo';
import { getSetting } from '../../src/repositories/settingsRepo';
import { getTrip } from '../../src/repositories/tripsRepo';
import { evalExpression } from '../../src/lib/calc';
import { convertToBase } from '../../src/services/currency';
import { confirmAction, notify } from '../../src/components/feedback';
import {
  assertWriteIdentity,
  captureWriteIdentity,
} from '../../src/services/accountGuard';
import { AccountIdentityMismatchError } from '../../src/sync/identity';
import { Colors, fontSize, spacing } from '../../src/theme';
import { useTheme } from '../../src/theme/ThemeProvider';

export default function EditTransactionScreen() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { categories } = useCategories();
  const { spheres } = useSpheres();

  const [loaded, setLoaded] = useState(false);
  const [type, setType] = useState<TransactionType>('expense');
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('RUB');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [sphereId, setSphereId] = useState<string | null>(null);
  const [tripId, setTripId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [spentAt, setSpentAt] = useState<number>(Date.now());
  const [dateValid, setDateValid] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    (async () => {
      if (!id) return;
      const tx = await getTransaction(id);
      if (tx) {
        setType(tx.type);
        setMethod(tx.payment_method ?? null);
        setAmount(String(tx.amount));
        setCurrency(tx.currency);
        setCategoryId(tx.category_id);
        setSphereId(tx.sphere_id);
        setTripId(tx.trip_id);
        setNote(tx.note ?? '');
        setSpentAt(tx.spent_at);
      }
      setLoaded(true);
    })();
  }, [id]);

  const visibleCategories = useMemo(
    () =>
      type === 'income'
        ? categories.filter((c) => c.kind === 'income')
        : categories.filter(
            (c) => c.kind === 'expense' && (c.sphere_id == null || c.sphere_id === sphereId)
          ),
    [categories, type, sphereId]
  );

  // Смена сферы: категория чужой сферы больше не подходит — просим выбрать заново
  function pickSphere(next: string | null) {
    setSphereId(next);
    const cat = categories.find((c) => c.id === categoryId);
    if (cat && cat.sphere_id != null && cat.sphere_id !== next) setCategoryId(null);
  }

  const computed = evalExpression(amount);
  const amountValue = computed != null && computed > 0 ? computed : null;
  const amountError = amount.trim() && amountValue == null ? t('add.invalidAmount') : undefined;
  const canSave = !!id && amountValue != null && !!categoryId && dateValid && !saving;

  async function onSave() {
    if (!canSave || !id || amountValue == null || !categoryId) return;
    const identity = captureWriteIdentity();
    setSaving(true);
    try {
      const home = (await getSetting('base_currency')) || 'RUB';
      const homeConv = await convertToBase(amountValue, currency, home);
      let amountBase: number | null = null;
      let rateUsed: number | null = null;
      if (tripId) {
        const trip = await getTrip(tripId);
        if (trip) {
          const conv = await convertToBase(amountValue, currency, trip.base_currency);
          amountBase = conv.amountBase;
          rateUsed = conv.rate;
        }
      }
      assertWriteIdentity(identity);
      await updateTransaction(id, {
        paymentMethod: type === 'expense' ? method : null,
        amount: amountValue,
        currency,
        categoryId,
        sphereId: type === 'expense' ? sphereId : null,
        amountHome: homeConv.amountBase,
        rateHome: homeConv.rate,
        amountBase,
        rateUsed,
        note: note.trim() || null,
        spentAt,
      });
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
      message: t('expenses.deleteConfirm'),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    const identity = captureWriteIdentity();
    try {
      assertWriteIdentity(identity);
      await deleteTransaction(id);
      router.back();
    } catch (error) {
      notify(t('common.error'), error instanceof Error ? error.message : String(error));
    }
  }

  if (Platform.OS === 'web') {
    return (
      <View style={styles.container}>
        <ModalHeader title={t('common.edit')} onClose={() => router.back()} />
        {!loaded ? <View style={styles.center}><ActivityIndicator color={colors.primary} /></View> : (
          <section className="tp-edit-entry" aria-label={t('common.edit')} style={{
            '--edit-paper': colors.background, '--edit-ink': colors.text,
            '--edit-sub': colors.textMuted, '--edit-line': colors.border,
            '--edit-wash': colors.surfaceAlt, '--edit-accent': colors.primary,
            '--edit-soft': colors.primaryMuted,
          } as React.CSSProperties}>
            <style>{webEditStyles}</style>
            <div className="edit-entry-scroll">
              <div className="edit-entry-content">
                <div className="edit-entry-amount" style={{ '--digits': Math.max(1, amount.length) } as React.CSSProperties}>
                  <TextField label={t('common.amount')} value={amount} onChangeText={setAmount} error={amountError} keyboardType="decimal-pad" />
                  <span>{currency}</span>
                </div>
                <div className="edit-entry-field">
                  <Text style={styles.label}>{t('common.currency')}</Text>
                  <CurrencyPicker value={currency} onChange={setCurrency} />
                </div>
                {type === 'expense' && <div className="edit-entry-field">
                  <Text style={styles.label}>{t('payment.source')}</Text>
                  <div className="edit-entry-spheres" role="group" aria-label={t('payment.source')}>
                    {(['card', 'cash', null] as const).map(value =>
                      <button key={value ?? 'unknown'} aria-pressed={method === value} onClick={() => setMethod(value)}>
                        {t(`payment.${value ?? 'unknown'}`)}
                      </button>)}
                  </div>
                </div>}
                {type === 'expense' && spheres.length > 0 && <div className="edit-entry-field">
                  <Text style={styles.label}>{t('add.sphere')}</Text>
                  <div className="edit-entry-spheres" role="group" aria-label={t('add.sphere')}>
                    {spheres.map((sphere) => <button key={sphere.id} aria-pressed={sphereId === sphere.id}
                      onClick={() => pickSphere(sphereId === sphere.id ? null : sphere.id)}>{sphere.name}</button>)}
                  </div>
                </div>}
                <div className="edit-entry-field edit-entry-categories">
                  <Text style={styles.label}>{t('common.category')}</Text>
                  <CategoryPicker categories={visibleCategories} value={categoryId} onChange={setCategoryId} />
                </div>
                <div className="edit-entry-details">
                  <TextField label={t('common.note')} value={note} onChangeText={setNote} />
                  <DateField label={t('common.dateTime')} mode="datetime" clearable={false} value={spentAt}
                    onChange={(value) => value != null && setSpentAt(value)} onValidityChange={setDateValid} locale={i18n.language} />
                </div>
              </div>
            </div>
            <footer>
              <Button title={t('common.save')} onPress={onSave} disabled={!canSave} loading={saving} />
              <Button title={t('common.delete')} variant="danger" onPress={onDelete} />
            </footer>
          </section>
        )}
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <ModalHeader title={t('common.edit')} onClose={() => router.back()} />
      {!loaded ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <TextField
            label={t('common.amount')}
            value={amount}
            error={amountError}
            onChangeText={setAmount}
            keyboardType="decimal-pad"
          />

          <View style={styles.field}>
            <Text style={styles.label}>{t('common.currency')}</Text>
            <CurrencyPicker value={currency} onChange={setCurrency} />
          </View>

          {type === 'expense' && spheres.length > 0 ? (
            <View style={styles.field}>
              <Text style={styles.label}>{t('add.sphere')}</Text>
              <View style={styles.chipRow}>
                {spheres.map((s) => (
                  <Text
                    key={s.id}
                    onPress={() => pickSphere(sphereId === s.id ? null : s.id)}
                    style={[styles.chip, sphereId === s.id && styles.chipActive]}
                  >
                    {s.name}
                  </Text>
                ))}
              </View>
            </View>
          ) : null}

          <View style={styles.field}>
            <Text style={styles.label}>{t('common.category')}</Text>
            <CategoryPicker
              categories={visibleCategories}
              value={categoryId}
              onChange={setCategoryId}
            />
          </View>

          <TextField label={t('common.note')} value={note} onChangeText={setNote} />

          <DateField
            label={t('common.dateTime')}
            mode="datetime"
            clearable={false}
            value={spentAt}
            onChange={(v) => v != null && setSpentAt(v)}
            locale={i18n.language}
          />

          <Button
            title={t('common.save')}
            onPress={onSave}
            disabled={!canSave}
            loading={saving}
            style={{ marginTop: spacing.sm }}
          />
          <Button title={t('common.delete')} variant="danger" onPress={onDelete} />
        </ScrollView>
      )}
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  body: { padding: spacing.lg, gap: spacing.lg },
  field: { gap: spacing.sm },
  label: { fontSize: fontSize.sm, color: colors.textMuted },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.text,
    fontSize: fontSize.sm,
    overflow: 'hidden',
  },
  chipActive: {
    backgroundColor: colors.primaryMuted,
    borderColor: colors.primary,
    color: colors.primary,
  },
});

const webEditStyles = `
.tp-edit-entry {
  display:flex; flex:1; min-height:0; flex-direction:column; color:var(--edit-ink); background:var(--edit-paper);
  font:16px/1.35 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;
  letter-spacing:-.02em; font-variant-numeric:tabular-nums;
}
.tp-edit-entry .edit-entry-scroll { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain }
.tp-edit-entry .edit-entry-content,.tp-edit-entry footer { box-sizing:border-box; width:100%; max-width:560px; margin:0 auto; padding:0 20px 24px }
.tp-edit-entry .edit-entry-content { display:flex; flex-direction:column; gap:22px }
.tp-edit-entry .edit-entry-amount { display:flex; align-items:center; gap:12px; padding:17px 0 2px }
.tp-edit-entry .edit-entry-amount > div { flex:1; min-width:0; container-type:inline-size }
.tp-edit-entry .edit-entry-amount input {
  border:0; border-radius:0; background:transparent; padding:0; height:76px;
  font-size:clamp(16px,calc(100cqw / var(--digits) / .58),clamp(43px,13vw,60px));
  font-weight:500; letter-spacing:-.055em; font-variant-numeric:tabular-nums;
}
.tp-edit-entry .edit-entry-amount input:focus-visible { outline:2px solid var(--edit-accent); outline-offset:3px; border-radius:8px }
.tp-edit-entry .edit-entry-amount > span { align-self:flex-end; margin-bottom:22px; color:var(--edit-accent); background:var(--edit-soft); border-radius:18px; padding:7px 11px; font-size:15px; font-weight:500 }
.tp-edit-entry .edit-entry-field { display:flex; flex-direction:column; gap:9px }
.tp-edit-entry .edit-entry-spheres { display:flex; flex-wrap:wrap; gap:7px }
.tp-edit-entry .edit-entry-spheres button {
  border:1px solid transparent; background:var(--edit-wash); color:var(--edit-ink); font:inherit; font-size:14px;
  min-height:40px; padding:8px 13px; border-radius:24px; cursor:pointer; max-width:100%; overflow-wrap:anywhere;
}
.tp-edit-entry .edit-entry-spheres button[aria-pressed=true] { color:var(--edit-accent); background:var(--edit-soft) }
.tp-edit-entry .edit-entry-spheres button:focus-visible { outline:2px solid var(--edit-accent); outline-offset:2px }
.tp-edit-entry .edit-entry-categories { padding-bottom:21px; border-bottom:1px solid var(--edit-line) }
.tp-edit-entry .edit-entry-details { display:flex; flex-direction:column; gap:20px }
.tp-edit-entry footer { display:flex; flex-direction:column; gap:8px; padding-top:12px; padding-bottom:max(20px,env(safe-area-inset-bottom,0px)); border-top:1px solid var(--edit-line) }
@media (max-height:680px) { .tp-edit-entry .edit-entry-amount { padding-top:0 } .tp-edit-entry .edit-entry-content { gap:17px } }
@media (max-height:440px) {
  .tp-edit-entry footer { flex-direction:row; padding-top:8px; padding-bottom:max(8px,env(safe-area-inset-bottom,0px)) }
  .tp-edit-entry footer > * { flex:1; min-width:0 }
}
`;
