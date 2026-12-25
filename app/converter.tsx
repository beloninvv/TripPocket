import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { CurrencyPicker } from '../src/components/CurrencyPicker';
import { ModalHeader } from '../src/components/ModalHeader';
import { TextField } from '../src/components/TextField';
import { ToolCurrency, WebToolPage } from '../src/components/WebToolsUI';
import { evalExpression } from '../src/lib/calc';
import { formatAmount } from '../src/lib/currencies';
import { getSetting } from '../src/repositories/settingsRepo';
import { convertToBase } from '../src/services/currency';
import { Colors, fontSize, fontWeight, radius, spacing } from '../src/theme';
import { useTheme } from '../src/theme/ThemeProvider';

export default function ConverterScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const [amount, setAmount] = useState('');
  const [from, setFrom] = useState('USD');
  const [to, setTo] = useState('RUB');
  const [result, setResult] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    getSetting('base_currency').then((c) => c && setTo(c));
  }, []);

  const value = evalExpression(amount);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (value == null || value <= 0) {
        setResult(null);
        return;
      }
      setLoading(true);
      const { amountBase } = await convertToBase(value, from, to);
      if (!cancelled) {
        setResult(amountBase);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [value, from, to]);

  if (Platform.OS === 'web') return (
    <WebToolPage title={t('converter.title')} onClose={() => router.back()}>
      <p className="tools-intro">{t('converter.intro')}</p>
      <div className="tools-exchange">
        <div className="tools-amount">
          <label htmlFor="converter-amount">{t('common.amount')}</label>
          <div>
            <input id="converter-amount" inputMode="decimal" autoComplete="off" placeholder="0"
              value={amount} onChange={(event) => setAmount(event.target.value)} autoFocus />
            <span>{from}</span>
          </div>
        </div>
        <ToolCurrency label={t('converter.from')} value={from} onChange={setFrom} />
        <button className="tools-exchange-arrow" aria-label={t('converter.swap')}
          onClick={() => { setFrom(to); setTo(from); }}>
          <Ionicons name="swap-vertical" size={19} color={colors.primary} />
        </button>
        <ToolCurrency label={t('converter.result')} value={to} onChange={setTo} />
      </div>
      <div className="tools-result" aria-live="polite" aria-busy={loading}>
        <span className="tools-result-label">{t('converter.result')} · {to}</span>
        <strong className="tools-result-value">
          {result != null ? formatAmount(result, to) : loading ? '…' : '—'}
        </strong>
        {value != null && value > 0 && result != null && <span className="tools-result-note">
          {formatAmount(value, from)} → {formatAmount(result, to)}
        </span>}
      </div>
      <button className="tools-link" onClick={() => router.push('/rates')}>
        <Ionicons name="options-outline" size={16} color={colors.primary} />
        {t('rates.manage')}
        <Ionicons name="chevron-forward" size={14} color={colors.primary} />
      </button>
    </WebToolPage>
  );

  return (
    <View style={styles.container}>
      <ModalHeader title={t('converter.title')} onClose={() => router.back()} />
      <View style={styles.body}>
        <TextField
          label={t('common.amount')}
          placeholder="0"
          value={amount}
          onChangeText={setAmount}
          keyboardType="numbers-and-punctuation"
          autoFocus
        />

        <View style={styles.field}>
          <Text style={styles.label}>{t('converter.from')}</Text>
          <CurrencyPicker value={from} onChange={setFrom} />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>{t('converter.result')}</Text>
          <CurrencyPicker value={to} onChange={setTo} />
        </View>

        <View style={styles.resultBox}>
          <Text style={styles.resultValue}>
            {result != null
              ? formatAmount(result, to)
              : loading
                ? '…'
                : '—'}
          </Text>
        </View>
      </View>
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  body: { padding: spacing.lg, gap: spacing.lg },
  field: { gap: spacing.sm },
  label: { fontSize: fontSize.sm, color: colors.textMuted },
  resultBox: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.xl,
    alignItems: 'center',
    marginTop: spacing.sm,
  },
  resultValue: {
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
    color: colors.text,
  },
});
