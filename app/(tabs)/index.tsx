import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { FundPersonalShare } from '../../src/components/FundPersonalShare';
import { parsePersonalShare } from '../../src/lib/fund';
import { addFundEntry, FundUnavailableError } from '../../src/repositories/fundsRepo';
import { WebEntryForm } from '../../src/components/WebEntryForm';
import { useUpdateHold } from '../../src/components/WebPilotStatus';
import { Button } from '../../src/components/Button';
import { CategoryPicker } from '../../src/components/CategoryPicker';
import { CurrencyPicker } from '../../src/components/CurrencyPicker';
import { DateField } from '../../src/components/DateField';
import { Screen } from '../../src/components/Screen';
import { TextField } from '../../src/components/TextField';
import { ToggleRow } from '../../src/components/ToggleRow';
import {
  useActiveTrip,
  useHomeCurrency,
  usePaymentFunds,
  useCategories,
  useSpheres,
  useTemplates,
  useTransactions,
} from '../../src/hooks/data';
import type { PaymentMethod, TemplateRow, TransactionType } from '../../src/db/types';
import { evalExpression, looksLikeExpression } from '../../src/lib/calc';
import { formatAmount } from '../../src/lib/currencies';
import { endOfMonth, startOfDay, startOfMonth } from '../../src/lib/date';
import { TRAVEL_SPHERE_ID } from '../../src/db/migrations';
import { addTransaction } from '../../src/repositories/transactionsRepo';
import { getSetting, setSetting } from '../../src/repositories/settingsRepo';
import { convertToBase } from '../../src/services/currency';
import { homeAmount } from '../../src/services/analytics';
import {
  assertWriteIdentity,
  captureWriteIdentity,
} from '../../src/services/accountGuard';
import { AccountIdentityMismatchError } from '../../src/sync/identity';
import { notify } from '../../src/components/feedback';
import { Colors, fontSize, fontWeight, radius, spacing } from '../../src/theme';
import { useTheme } from '../../src/theme/ThemeProvider';

export default function AddTransactionScreen() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { trip, loading: loadingTrip } = useActiveTrip();
  const { categories } = useCategories();
  const { spheres } = useSpheres();
  const { templates } = useTemplates(Platform.OS !== 'web');
  const { funds: allFunds, reload: reloadFunds } = usePaymentFunds(Platform.OS === 'web');
  const funds = useMemo(() => allFunds.filter(f => !f.is_archived), [allFunds]);
  const [method, setMethod] = useState<PaymentMethod>('card');
  const [paymentFundId, setPaymentFundId] = useState('');
  const [personalAmount, setPersonalAmount] = useState('');

  const [type, setType] = useState<TransactionType>('expense');
  const paymentFund = Platform.OS === 'web' && type === 'expense' ? funds.find((f) => f.id === paymentFundId) : undefined;
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('');
  const home = useHomeCurrency();
  const [sphereId, setSphereId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [nativeInTrip, setInTrip] = useState(false);
  // A web draft can only opt into the specific trip that was shown to the user.
  const [linked, setLinked] = useState<{ id: string; sphere: string | null } | null>(null);
  const webTrip = type === 'expense' && linked && linked.id === trip?.id ? linked : null;
  const inTrip = Platform.OS === 'web' ? !!webTrip : nativeInTrip;
  const requestedSphere = webTrip ? webTrip.sphere : sphereId;
  // A custom sphere may have been deleted in settings while this tab was mounted.
  const selectedSphere = requestedSphere && spheres.length && !spheres.some(s => s.id === requestedSphere)
    ? spheres[0].id : requestedSphere;
  useEffect(() => { setLinked(null); }, [trip?.id]);
  const [note, setNote] = useState('');
  const [spentAt, setSpentAt] = useState<number | null>(null); // null = «Сейчас»
  const [saving, setSaving] = useState(false);
  const [pickedOptions, setPickedOptions] = useState(false);
  // The other tabs can be in front of this still-mounted draft.
  useUpdateHold(saving || !!amount || !!note || !!personalAmount || !!paymentFundId ||
    !!webTrip || spentAt !== null || method !== 'card' || pickedOptions);
  const [savedFlash, setSavedFlash] = useState(false);
  const saveLock = useRef(false);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currencyTouched = useRef(false);
  const sphereTouched = useRef(false);
  const tripTouched = useRef(false);
  const categoryTouched = useRef(false);

  // Only the native entry screen displays monthly totals and templates.
  const monthFrom = startOfMonth(Date.now());
  const { transactions: monthTx, reload: reloadMonth } = useTransactions({
    type: 'expense',
    from: monthFrom,
    to: endOfMonth(monthFrom),
  }, Platform.OS !== 'web');

  // Стартовая валюта: последняя использованная, иначе домашняя
  useEffect(() => {
    if (currencyTouched.current) return;
    getSetting('last_currency').then((last) => {
      if (currencyTouched.current) return;
      setCurrency(last || home);
    });
  }, [home]);

  // Стартовая сфера: в поездке — «Путешествия», иначе последняя использованная
  useEffect(() => {
    if (sphereTouched.current || spheres.length === 0) return;
    if (nativeInTrip) {
      const travel = spheres.find((s) => s.id === TRAVEL_SPHERE_ID);
      if (travel) {
        setSphereId(travel.id);
        return;
      }
    }
    getSetting('last_sphere').then((last) => {
      if (sphereTouched.current) return;
      const found = spheres.find((s) => s.id === last);
      setSphereId(found?.id ?? spheres[0].id);
    });
  }, [spheres, nativeInTrip]);

  // Тумблер поездки: последний выбор пользователя, иначе — включён,
  // если сегодня внутри дат поездки
  useEffect(() => {
    if (Platform.OS === 'web' || tripTouched.current) return;
    if (!trip) {
      setInTrip(false);
      return;
    }
    getSetting('last_in_trip').then((last) => {
      if (tripTouched.current) return;
      if (last != null) {
        setInTrip(last === '1');
        return;
      }
      const now = Date.now();
      const started = trip.start_date == null || now >= startOfDay(trip.start_date);
      const notEnded = trip.end_date == null || now <= trip.end_date + 86400000;
      setInTrip(trip.start_date != null && started && notEnded);
    });
  }, [trip?.id]);

  function pickCurrency(code: string) {
    currencyTouched.current = true;
    setCurrency(code);
  }

  function pickSphere(id: string) {
    sphereTouched.current = true;
    setSphereId(id);
    setSetting('last_sphere', id).catch(() => {});
  }

  function applyTemplate(tpl: TemplateRow) {
    if (paymentFund) return;
    if (tpl.amount != null) setAmount(String(tpl.amount));
    if (tpl.currency) {
      currencyTouched.current = true;
      setCurrency(tpl.currency);
    }
    setType('expense');
    categoryTouched.current = true;
    setCategoryId(tpl.category_id);
    if (tpl.note) setNote(tpl.note);
  }

  // Категории текущего типа; расходные — общие плюс выбранной сферы
  const visibleCategories = useMemo(() => {
    if (type === 'income') return categories.filter((c) => c.kind === 'income');
    return categories.filter(
      (c) => c.kind === 'expense' && (c.sphere_id == null || c.sphere_id === selectedSphere)
    );
  }, [categories, type, selectedSphere]);

  // Выбранная категория могла пропасть при смене типа/сферы
  useEffect(() => {
    if (categoryId && !visibleCategories.some((c) => c.id === categoryId)) {
      setCategoryId(null);
    }
  }, [visibleCategories, categoryId]);

  // Стартовая категория: последняя использованная, если она видна
  useEffect(() => {
    if (categoryTouched.current || categoryId || visibleCategories.length === 0) return;
    getSetting('last_category').then((last) => {
      if (categoryTouched.current || !last) return;
      if (visibleCategories.some((c) => c.id === last)) {
        setCategoryId((cur) => cur ?? last);
      }
    });
  }, [visibleCategories, categoryId]);

  function pickCategory(id: string) {
    categoryTouched.current = true;
    setCategoryId(id);
  }

  const todaySpent = useMemo(() => {
    const today = startOfDay(Date.now());
    let sum = 0;
    for (const tx of monthTx) {
      if (tx.spent_at >= today) sum += homeAmount(tx, home) ?? 0;
    }
    return sum;
  }, [monthTx, home]);
  const monthSpent = useMemo(() => {
    let sum = 0;
    for (const tx of monthTx) sum += homeAmount(tx, home) ?? 0;
    return sum;
  }, [monthTx, home]);

  useEffect(() => {
    return () => {
      if (flashTimer.current) clearTimeout(flashTimer.current);
    };
  }, []);

  const computed = evalExpression(amount);
  const amountValue = computed != null && computed > 0 ? computed : null;
  const showPreview = looksLikeExpression(amount) && amountValue != null;
  const share = amountValue == null ? null : parsePersonalShare(personalAmount, amountValue);
  const canSave = amountValue != null && (paymentFund ? share != null : !!categoryId && !paymentFundId) && !saving;

  // Живой пересчёт в домашнюю валюту (учитывает ручной курс)
  const [homePreview, setHomePreview] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (paymentFund || amountValue == null || !currency || currency === home) {
      setHomePreview(null);
      return;
    }
    convertToBase(amountValue, currency, home).then(({ amountBase }) => {
      if (!cancelled) setHomePreview(amountBase);
    });
    return () => {
      cancelled = true;
    };
  }, [amountValue, currency, home, paymentFund]);

  async function onSave() {
    if (saveLock.current || !canSave || amountValue == null) return;
    saveLock.current = true;
    // Capture before the first network/currency await. A logout or account
    // switch during conversion must not retarget this save to another wallet.
    const identity = captureWriteIdentity();
    setSaving(true);
    try {
      if (paymentFund) {
        assertWriteIdentity(identity);
        await addFundEntry({ fundId: paymentFund.id, type: 'expense', amount: amountValue,
          personalAmount: share!, source: share === amountValue ? 'me' : null,
          note: note.trim() || null, spentAt: spentAt ?? Date.now() });
        assertWriteIdentity(identity);
        setPaymentFundId('');
        setPickedOptions(false);
        setPersonalAmount('');
        setAmount('');
        setNote('');
        setSpentAt(null);
        setLinked(null);
        setSavedFlash(true);
        if (flashTimer.current) clearTimeout(flashTimer.current);
        flashTimer.current = setTimeout(() => setSavedFlash(false), 1800);
        return;
      }
      if (!categoryId) return;
      const homeConv = await convertToBase(amountValue, currency, home);
      const isExpense = type === 'expense';
      const useTrip = isExpense && inTrip && !!trip;
      let amountBase: number | null = null;
      let rateUsed: number | null = null;
      if (useTrip && trip) {
        const conv = await convertToBase(amountValue, currency, trip.base_currency);
        amountBase = conv.amountBase;
        rateUsed = conv.rate;
      }
      assertWriteIdentity(identity);
      await addTransaction({
        type,
        paymentMethod: isExpense && Platform.OS === 'web' ? method : null,
        amount: amountValue,
        currency,
        categoryId,
        sphereId: isExpense ? selectedSphere : null,
        tripId: useTrip && trip ? trip.id : null,
        amountHome: homeConv.amountBase,
        rateHome: homeConv.rate,
        amountBase,
        rateUsed,
        note: note.trim() || null,
        spentAt: spentAt ?? undefined,
      });
      assertWriteIdentity(identity);
      setSetting('last_currency', currency).catch(() => {});
      if (isExpense) {
        setSetting('last_category', categoryId).catch(() => {});
        if (trip && Platform.OS !== 'web') {
          setSetting('last_in_trip', useTrip ? '1' : '0').catch(() => {});
        }
      }
      setMethod('card');
      setPickedOptions(false);
      if (Platform.OS !== 'web') reloadMonth();
      // Привязка в PWA действует на одну покупку. В Expo Go сохраняем прошлый выбор.
      setAmount('');
      setNote('');
      setSpentAt(null);
      setLinked(null);
      setSavedFlash(true);
      if (flashTimer.current) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setSavedFlash(false), 1800);
    } catch (error) {
      if (error instanceof AccountIdentityMismatchError) {
        notify(t('account.changedDuringSave'));
      } else if (error instanceof FundUnavailableError) {
        notify(t('funds.unavailable'));
        await reloadFunds();
      } else {
        notify(t('common.error'), error instanceof Error ? error.message : String(error));
      }
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  if (Platform.OS === 'web') {
    return (
      <WebEntryForm
        type={type}
        onType={(next) => {
          if (next !== type) setPickedOptions(true);
          if (next === 'income') { setLinked(null); setPaymentFundId(''); setPersonalAmount(''); }
          setType(next);
        }}
        amount={amount}
        invalidAmount={amount.trim().length > 0 && amountValue == null}
        onAmount={setAmount}
        currency={paymentFund?.currency ?? currency}
        onCurrency={(code) => { setPickedOptions(true); pickCurrency(code); }}
        calculation={showPreview ? formatAmount(amountValue!, paymentFund?.currency ?? currency) : null}
        conversion={!paymentFund && homePreview != null ? formatAmount(homePreview, home) : null}
        paymentMethod={method}
        onMethod={setMethod}
        spheres={spheres}
        sphereId={selectedSphere}
        onSphere={(id) => {
          setPickedOptions(true);
          if (webTrip) setLinked({ ...webTrip, sphere: id });
          else pickSphere(id);
        }}
        trip={trip}
        inTrip={inTrip}
        onTrip={() => setLinked(trip && !webTrip ? {
          id: trip.id,
          sphere: spheres.find((s) => s.id === TRAVEL_SPHERE_ID)?.id ?? sphereId,
        } : null)}
        funds={funds}
        paymentFundId={paymentFundId}
        onPaymentFund={(id) => {
          setPaymentFundId(id);
          setPersonalAmount('');
          if (id) { setLinked(null); setMethod('card'); }
        }}
        personalShare={paymentFund ? <FundPersonalShare amount={amountValue} currency={paymentFund.currency} value={personalAmount} onChange={setPersonalAmount} disabled={saving} /> : null}
        note={note}
        onNote={setNote}
        spentAt={spentAt}
        onDate={setSpentAt}
        saving={saving}
        canSave={canSave && (paymentFund ? true : !!currency && !(webTrip && loadingTrip)
          && visibleCategories.some((c) => c.id === categoryId))}
        saved={savedFlash}
        onSave={onSave}
      >
        <CategoryPicker compact key={type + selectedSphere} categories={visibleCategories} value={categoryId}
          onChange={(id) => { setPickedOptions(true); pickCategory(id); }} />
      </WebEntryForm>
    );
  }

  return (
    <Screen title={t('add.title')}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.tripRow}>
            <Text style={styles.pace}>
              {t('add.monthSpent')}: {formatAmount(monthSpent, home)} ·{' '}
              {t('common.today')}: {formatAmount(todaySpent, home)}
            </Text>
          </View>

          {/* Тип записи */}
          <View style={styles.typeRow}>
            {(['expense', 'income'] as const).map((tp) => (
              <Pressable
                key={tp}
                style={[styles.typeBtn, type === tp && styles.typeBtnActive]}
                onPress={() => setType(tp)}
              >
                <Text style={[styles.typeText, type === tp && styles.typeTextActive]}>
                  {t(`common.${tp}`)}
                </Text>
              </Pressable>
            ))}
          </View>

          {type === 'expense' ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.tplRow}
              keyboardShouldPersistTaps="handled"
            >
              {templates.map((tpl) => (
                <Pressable key={tpl.id} style={styles.tplChip} onPress={() => applyTemplate(tpl)}>
                  <Text style={styles.tplText}>{tpl.name}</Text>
                </Pressable>
              ))}
              <Pressable
                style={[styles.tplChip, styles.tplManage]}
                onPress={() => router.push('/templates')}
              >
                <Ionicons name="add" size={16} color={colors.primary} />
                <Text style={[styles.tplText, { color: colors.primary }]}>
                  {t('templates.pick')}
                </Text>
              </Pressable>
            </ScrollView>
          ) : null}

          <View style={styles.amountWrap}>
            <TextInput
              value={amount}
              onChangeText={setAmount}
              placeholder={t('add.amountPlaceholder')}
              placeholderTextColor={colors.textFaint}
              keyboardType="numbers-and-punctuation"
              style={styles.amountInput}
              autoFocus
            />
            {showPreview ? (
              <Text style={styles.preview}>= {formatAmount(amountValue!, currency)}</Text>
            ) : null}
            {homePreview != null ? (
              <Text style={styles.preview}>≈ {formatAmount(homePreview, home)}</Text>
            ) : null}
          </View>

          <View style={styles.opsRow}>
            {(['+', '-', '*', '/'] as const).map((op) => (
              <Pressable
                key={op}
                style={styles.opBtn}
                onPress={() => setAmount((a) => a + op)}
              >
                <Text style={styles.opText}>{OP_LABELS[op]}</Text>
              </Pressable>
            ))}
            <Pressable
              style={styles.opBtn}
              onPress={() => setAmount((a) => a.slice(0, -1))}
            >
              <Text style={styles.opText}>⌫</Text>
            </Pressable>
          </View>

          <CurrencyPicker value={currency} onChange={pickCurrency} />

          {type === 'expense' ? (
            <View style={styles.section}>
              <Text style={styles.label}>{t('add.sphere')}</Text>
              <View style={styles.sphereRow}>
                {spheres.map((s) => (
                  <Pressable
                    key={s.id}
                    style={[styles.sphereChip, sphereId === s.id && styles.sphereChipActive]}
                    onPress={() => pickSphere(s.id)}
                  >
                    {s.icon ? (
                      <Ionicons
                        name={s.icon as keyof typeof Ionicons.glyphMap}
                        size={15}
                        color={sphereId === s.id ? colors.primary : colors.textMuted}
                      />
                    ) : null}
                    <Text
                      style={[styles.sphereText, sphereId === s.id && styles.sphereTextActive]}
                    >
                      {s.name}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}

          <View style={styles.section}>
            <Text style={styles.label}>{t('add.pickCategory')}</Text>
            <CategoryPicker
              categories={visibleCategories}
              value={categoryId}
              onChange={pickCategory}
            />
          </View>

          {type === 'expense' && trip ? (
            <ToggleRow
              label={`${t('add.inTrip')} · ${trip.name}`}
              hint={t('add.inTripHint')}
              value={inTrip}
              onValueChange={(v) => {
                tripTouched.current = true;
                setInTrip(v);
                // Включили поездку — сфера «Путешествия»; выключили — вернуть свою
                if (v) {
                  const travel = spheres.find((s) => s.id === TRAVEL_SPHERE_ID);
                  if (travel) setSphereId(travel.id);
                } else {
                  getSetting('last_sphere').then((last) => {
                    const found = spheres.find((s) => s.id === last);
                    setSphereId(found?.id ?? spheres[0]?.id ?? null);
                  });
                }
              }}
            />
          ) : null}

          <TextField
            label={t('common.note')}
            placeholder={t('add.notePlaceholder')}
            value={note}
            onChangeText={setNote}
          />

          <DateField
            label={t('common.dateTime')}
            mode="datetime"
            value={spentAt}
            onChange={setSpentAt}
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

          {savedFlash ? (
            <Pressable onPress={() => router.push('/expenses')}>
              <Text style={styles.saved}>✓ {t('add.saved')}</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const OP_LABELS: Record<string, string> = { '+': '+', '-': '−', '*': '×', '/': '÷' };

const makeStyles = (colors: Colors) => StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: spacing.lg, gap: spacing.lg },
  tripRow: { gap: 2 },
  pace: { fontSize: fontSize.xs, color: colors.textFaint },
  typeRow: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 3,
  },
  typeBtn: {
    flex: 1,
    paddingVertical: spacing.sm,
    borderRadius: radius.md - 3,
    alignItems: 'center',
  },
  typeBtnActive: { backgroundColor: colors.primaryMuted },
  typeText: { fontSize: fontSize.md, color: colors.textMuted, fontWeight: fontWeight.medium },
  typeTextActive: { color: colors.primary, fontWeight: fontWeight.semibold },
  amountWrap: { alignItems: 'center', paddingVertical: spacing.md },
  amountInput: {
    fontSize: fontSize.xxl,
    fontWeight: fontWeight.bold,
    color: colors.text,
    textAlign: 'center',
    minWidth: 160,
  },
  preview: { marginTop: spacing.xs, fontSize: fontSize.md, color: colors.textMuted },
  tplRow: { gap: spacing.sm, paddingVertical: spacing.xs },
  tplChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  tplManage: { backgroundColor: colors.primaryMuted, borderColor: colors.primary },
  tplText: { fontSize: fontSize.sm, color: colors.text, fontWeight: fontWeight.medium },
  opsRow: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm },
  opBtn: {
    width: 52,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  opText: { fontSize: fontSize.lg, color: colors.text },
  section: { gap: spacing.sm },
  label: { fontSize: fontSize.sm, color: colors.textMuted },
  sphereRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  sphereChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  sphereChipActive: { backgroundColor: colors.primaryMuted, borderColor: colors.primary },
  sphereText: { fontSize: fontSize.sm, color: colors.text, fontWeight: fontWeight.medium },
  sphereTextActive: { color: colors.primary, fontWeight: fontWeight.semibold },
  saved: {
    textAlign: 'center',
    color: colors.success,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
    marginTop: spacing.sm,
  },
});
