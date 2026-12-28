import { useTranslation } from 'react-i18next';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { parsePersonalShare } from '../lib/fund';
import { formatAmount } from '../lib/currencies';
import { useTheme } from '../theme/ThemeProvider';
import { TextField } from './TextField';

type Props = {
  amount: number | null;
  currency: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  editing?: boolean;
};

export function FundPersonalShare({ amount, currency, value, onChange, disabled, editing }: Props) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const share = amount == null ? null : parsePersonalShare(value, amount);
  const invalid = !!value.trim() && share == null;
  const summary = editing ? 'guide.purchaseTotals' : share === 0 ? 'guide.paidOther' : 'guide.paid';
  return <View style={[styles.card, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
    <Text style={{ color: colors.text, fontSize: 15, fontWeight: '600' }}>{t('payment.shareTitle')}</Text>
    <Text accessibilityLiveRegion={Platform.OS === 'web' ? 'polite' : undefined} style={{
      color: colors.textMuted, fontSize: Platform.OS === 'web' ? 14 : 13, lineHeight: Platform.OS === 'web' ? 20 : 19,
    }}>
      {Platform.OS === 'web' && amount != null && share != null ? t(summary, {
        amount: formatAmount(amount, currency), share: formatAmount(share, currency),
      }) : t('payment.shareHint')}
    </Text>
    <View style={styles.shortcuts}>
      {[{ key: 'all', next: amount == null ? '' : String(amount) }, { key: 'none', next: '0' }].map(({ key, next }) =>
        <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: value === next && next !== '', disabled: !!disabled || amount == null }}
          disabled={disabled || amount == null} onPress={() => onChange(next)}
          style={[styles.chip, { borderColor: colors.border, backgroundColor: value === next && next !== '' ? colors.primaryMuted : colors.background }]}>
          <Text style={{ color: colors.primary, fontSize: 14, fontWeight: '500' }}>{t(`payment.${key}`)}</Text>
        </Pressable>)}
    </View>
    <TextField label={`${t('payment.shareAmount')} · ${currency}`} accessibilityLabel={`${t('payment.shareAmount')} · ${currency}`}
      keyboardType="decimal-pad" inputMode="decimal" value={value} onChangeText={onChange} editable={!disabled}
      placeholder={t('payment.sharePlaceholder')} />
    {invalid && <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 12 }}>{t('payment.shareInvalid')}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 10, borderRadius: 20, borderWidth: 1 },
  shortcuts: { flexDirection: 'row', gap: 8 },
  chip: { paddingHorizontal: 15, paddingVertical: 10, borderWidth: 1, borderRadius: 22 },
});
