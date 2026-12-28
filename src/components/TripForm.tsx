import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from './Button';
import { CurrencyPicker } from './CurrencyPicker';
import { DateField } from './DateField';
import { TextField } from './TextField';
import { TripArtwork } from './TripArtwork';
import { optionalAmount } from '../lib/calc';
import { Colors, fontSize, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

export type TripFormValues = {
  name: string;
  baseCurrency: string;
  budget: number | null;
  startDate: number | null;
  endDate: number | null;
};

type Props = {
  initial: TripFormValues;
  submitLabel: string;
  onSubmit: (values: TripFormValues) => Promise<void>;
  onDelete?: () => void;
};

export function TripForm({ initial, submitLabel, onSubmit, onDelete }: Props) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const [name, setName] = useState(initial.name);
  const [baseCurrency, setBaseCurrency] = useState(initial.baseCurrency);
  const [budget, setBudget] = useState(
    initial.budget != null ? String(initial.budget) : ''
  );
  const [startDate, setStartDate] = useState<number | null>(initial.startDate);
  const [endDate, setEndDate] = useState<number | null>(initial.endDate);
  const [startValid, setStartValid] = useState(true);
  const [endValid, setEndValid] = useState(true);
  const [saving, setSaving] = useState(false);

  const parsedBudget = optionalAmount(budget, parseAmount);
  const budgetError = parsedBudget.invalid ? t('common.optionalAmountError') : undefined;
  const canSave = name.trim().length > 0 && !parsedBudget.invalid && startValid && endValid && !saving;

  async function submit() {
    if (!canSave) return;
    setSaving(true);
    try {
      await onSubmit({
        name,
        baseCurrency,
        budget: parsedBudget.value,
        startDate,
        endDate,
      });
    } finally {
      setSaving(false);
    }
  }

  if (Platform.OS === 'web') {
    return (
      <section className="tp-trip-form" aria-label={t('trips.title')} style={{
        '--form-paper': colors.background, '--form-ink': colors.text,
        '--form-sub': colors.textMuted, '--form-line': colors.border,
        '--form-wash': colors.surfaceAlt, '--form-accent': colors.primary,
      } as React.CSSProperties}>
        <style>{webTripFormStyles}</style>
        <div className="trip-form-scroll">
          <div className="trip-form-content">
            <div className="trip-form-art" aria-hidden="true">
              <TripArtwork seed="trippocket-plan-a-journey" />
              <span><Ionicons name="compass-outline" size={18} color="currentColor" />{t('trips.title')}</span>
            </div>
            <TextField label={t('trips.name')} placeholder={t('trips.namePlaceholder')}
              value={name} onChangeText={setName} autoFocus={initial.name.length === 0} />
            <div className="trip-form-budget" style={{ '--digits': Math.max(1, budget.length) } as React.CSSProperties}>
              <TextField label={t('trips.budget')} placeholder="0" error={budgetError}
                value={budget} onChangeText={setBudget} keyboardType="decimal-pad" />
              <span>{baseCurrency}</span>
            </div>
            <div className="trip-form-currency">
              <Text style={styles.label}>{t('trips.baseCurrency')}</Text>
              <CurrencyPicker value={baseCurrency} onChange={setBaseCurrency} />
            </div>
            <div className="trip-form-dates">
              <DateField label={t('trips.startDate')} value={startDate} onChange={setStartDate}
                onValidityChange={setStartValid} locale={i18n.language} />
              <DateField label={t('trips.endDate')} value={endDate} onChange={setEndDate}
                onValidityChange={setEndValid} locale={i18n.language} />
            </div>
          </div>
        </div>
        <footer>
          <Button title={submitLabel} onPress={submit} disabled={!canSave} loading={saving} />
          {onDelete && <Button title={t('common.delete')} variant="danger" onPress={onDelete} />}
        </footer>
      </section>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      <TextField
        label={t('trips.name')}
        placeholder={t('trips.namePlaceholder')}
        value={name}
        onChangeText={setName}
        autoFocus={initial.name.length === 0}
      />

      <View style={styles.field}>
        <Text style={styles.label}>{t('trips.baseCurrency')}</Text>
        <CurrencyPicker value={baseCurrency} onChange={setBaseCurrency} />
      </View>

      <TextField
        label={t('trips.budget')}
        error={budgetError}
        placeholder="0"
        value={budget}
        onChangeText={setBudget}
        keyboardType="decimal-pad"
      />

      <DateField
        label={t('trips.startDate')}
        value={startDate}
        onChange={setStartDate}
        locale={i18n.language}
      />
      <DateField
        label={t('trips.endDate')}
        value={endDate}
        onChange={setEndDate}
        locale={i18n.language}
      />

      <Button
        title={submitLabel}
        onPress={submit}
        disabled={!canSave}
        loading={saving}
        style={{ marginTop: spacing.sm }}
      />
      {onDelete ? (
        <Button title={t('common.delete')} variant="danger" onPress={onDelete} />
      ) : null}
    </ScrollView>
  );
}

function parseAmount(raw: string): number | null {
  const normalized = raw.replace(',', '.').trim();
  if (!normalized) return null;
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.lg },
  field: { gap: spacing.sm },
  label: { fontSize: fontSize.sm, color: colors.textMuted },
});

const webTripFormStyles = `
.tp-trip-form {
  display:flex; flex:1; min-height:0; flex-direction:column; color:var(--form-ink);
  font:16px/1.35 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;
  letter-spacing:-.02em; background:var(--form-paper);
}
.tp-trip-form .trip-form-scroll { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain }
.tp-trip-form .trip-form-content,.tp-trip-form footer {
  box-sizing:border-box; width:100%; max-width:560px; margin:0 auto; padding:0 20px 24px;
}
.tp-trip-form .trip-form-content { display:flex; flex-direction:column; gap:23px }
.tp-trip-form .trip-form-art { height:106px; border-radius:20px; overflow:hidden; position:relative; margin-bottom:2px }
.tp-trip-form .trip-form-art svg { width:100%; height:100%; display:block }
.tp-trip-form .trip-form-art > span {
  position:absolute; left:14px; bottom:12px; display:flex; align-items:center; gap:6px;
  padding:7px 11px; border-radius:20px; color:#302947; background:#fff9; font-size:12px; font-weight:600;
}
.tp-trip-form .trip-form-budget { display:flex; align-items:center; gap:12px; padding:18px 0 0; border-top:1px solid var(--form-line) }
.tp-trip-form .trip-form-budget > div { flex:1; min-width:0; container-type:inline-size }
.tp-trip-form .trip-form-budget > span { align-self:flex-end; margin-bottom:18px; color:var(--form-accent); font-size:17px; font-weight:500 }
.tp-trip-form .trip-form-budget input {
  height:72px; border:0; border-radius:0; padding:0; font-size:clamp(16px,calc(100cqw / var(--digits) / .58),46px); font-weight:500;
  letter-spacing:-.055em; background:transparent; font-variant-numeric:tabular-nums;
}
.tp-trip-form .trip-form-budget input:focus-visible { outline:2px solid var(--form-accent); outline-offset:3px; border-radius:8px }
.tp-trip-form .trip-form-currency { display:flex; flex-direction:column; gap:8px }
.tp-trip-form .trip-form-dates { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; padding-top:4px }
.tp-trip-form footer { display:flex; flex-direction:column; gap:8px; padding-top:12px; padding-bottom:max(20px,env(safe-area-inset-bottom,0px)); border-top:1px solid var(--form-line) }
@media (max-width:359px) { .tp-trip-form .trip-form-dates { grid-template-columns:minmax(0,1fr) } }
@media (max-height:680px) { .tp-trip-form .trip-form-art { height:78px } .tp-trip-form .trip-form-content { gap:18px } }
@media (max-height:440px) {
  .tp-trip-form footer { flex-direction:row; padding-top:8px; padding-bottom:max(8px,env(safe-area-inset-bottom,0px)) }
  .tp-trip-form footer > * { flex:1; min-width:0 }
}
`;
