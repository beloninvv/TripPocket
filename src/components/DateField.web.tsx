import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { fontSize, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type Props = {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  locale?: string;
  mode?: 'date' | 'datetime';
  clearable?: boolean;
  nullLabel?: string;
};

function inputValue(timestamp: number, withTime: boolean) {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return withTime ? `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}` : day;
}

/** Use the browser's accessible, local-time date control on web. */
export function DateField({ label, value, onChange, locale = 'ru', mode = 'date', clearable = true, nullLabel }: Props) {
  const { colors, isDark } = useTheme();
  const { t } = useTranslation();
  return (
    <View style={{ gap: spacing.sm, minWidth: 0 }}>
      <style>{`.tp-date-input:focus-visible { outline:2px solid ${colors.primary}; outline-offset:2px } .tp-date-input::-webkit-date-and-time-value { text-align:left }`}</style>
      <Text style={{ color: colors.textMuted, fontSize: 13, fontWeight: '500' }}>{label}{value == null && nullLabel ? ' · ' + nullLabel : ''}</Text>
      <input
        className="tp-date-input"
        aria-label={label}
        lang={locale}
        type={mode === 'datetime' ? 'datetime-local' : 'date'}
        value={value == null ? '' : inputValue(value, mode === 'datetime')}
        onChange={(event) => {
          const next = event.target.value;
          if (!next) {
            if (clearable) onChange(null);
            return;
          }
          const timestamp = new Date(mode === 'datetime' ? next : `${next}T00:00:00`).getTime();
          if (Number.isFinite(timestamp)) onChange(timestamp);
        }}
        style={{
          boxSizing: 'border-box', width: '100%', minWidth: 0, height: 50,
          backgroundColor: colors.surface, color: colors.text,
          border: `1px solid ${colors.border}`, borderRadius: 16,
          padding: `0 ${spacing.md}px`, fontSize: fontSize.md, fontFamily: 'inherit',
          colorScheme: isDark ? 'dark' : 'light',
        }}
      />
      {value != null && clearable ? (
        <button type="button" onClick={() => onChange(null)} style={{ color: colors.primary, alignSelf: 'flex-start', border: 0, background: 'none', padding: '3px 0', cursor: 'pointer', fontFamily: 'inherit', fontSize: fontSize.sm }}>
          {t('common.cancel')}
        </button>
      ) : null}
    </View>
  );
}
