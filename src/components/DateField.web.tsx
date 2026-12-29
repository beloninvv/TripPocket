import { useId, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { earliestLocalDateInput, localDateInput, parseLocalDateInput } from '../lib/localDateInput';
import { fontSize, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type Props = {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  onValidityChange?: (valid: boolean) => void;
  locale?: string;
  mode?: 'date' | 'datetime';
  clearable?: boolean;
  nullLabel?: string;
};

/** Use the browser's accessible, local-time date control on web. */
export function DateField({ label, value, onChange, onValidityChange, locale = 'ru', mode = 'date', clearable = true, nullLabel }: Props) {
  const { colors, isDark } = useTheme();
  const { t } = useTranslation();
  const errorId = useId();
  const [invalidDraft, setInvalidDraft] = useState<{ text: string; tooEarly: boolean } | null>(null);
  const withTime = mode === 'datetime';
  const first = earliestLocalDateInput(withTime);
  const invalid = invalidDraft !== null;

  function accept(next: number | null) {
    setInvalidDraft(null);
    onValidityChange?.(true);
    onChange(next);
  }

  return (
    <View style={{ gap: spacing.sm, minWidth: 0 }}>
      <style>{`.tp-date-frame:focus-within { outline:2px solid ${colors.primary}; outline-offset:2px }
        .tp-date-input::-webkit-date-and-time-value { min-width:0; text-align:left }`}</style>
      <Text style={{ color: colors.textMuted, fontSize: 13, fontWeight: '500' }}>{label}{value == null && nullLabel ? ' · ' + nullLabel : ''}</Text>
      {/* iOS can add the native picker padding outside its requested width.
          Keep the visible border and insets on a regular element instead. */}
      <label className="tp-date-frame" style={{
        display: 'flex', boxSizing: 'border-box', width: '100%', minWidth: 0, height: 50,
        padding: `0 ${spacing.md}px`, backgroundColor: colors.surface,
        border: `1px solid ${colors.border}`, borderRadius: 16,
      }}>
        <input
          className="tp-date-input"
          aria-label={label}
          lang={locale}
          type={withTime ? 'datetime-local' : 'date'}
          min={first}
          required={!clearable}
          aria-invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          value={invalidDraft?.text ?? (value == null ? '' : localDateInput(value, withTime))}
          onChange={(event) => {
            const { value: next, validity } = event.currentTarget;
            if (!next && clearable && !validity.badInput) return accept(null);
            const timestamp = parseLocalDateInput(next, withTime);
            if (validity.valid && timestamp != null) return accept(timestamp);
            setInvalidDraft({ text: next, tooEarly: validity.rangeUnderflow });
            onValidityChange?.(false);
          }}
          style={{
            width: '100%', minWidth: 0, maxWidth: '100%', height: '100%', margin: 0, padding: 0,
            background: 'transparent', border: 0, outline: 'none', color: colors.text,
            fontSize: fontSize.md, fontFamily: 'inherit', colorScheme: isDark ? 'dark' : 'light',
          }}
        />
      </label>
      {invalidDraft && <span id={errorId} role="alert" style={{ color: colors.danger, fontSize: fontSize.sm }}>
        {invalidDraft.tooEarly ? t('common.dateTooEarly', { first: first.replace('T', ' ') })
          : t(withTime ? 'common.invalidDateTime' : 'common.invalidDate')}
      </span>}
      {(value != null || invalid) && clearable ? (
        <button type="button" onClick={() => accept(null)} style={{ color: colors.primary, alignSelf: 'flex-start', border: 0, background: 'none', padding: '3px 0', cursor: 'pointer', fontFamily: 'inherit', fontSize: fontSize.sm }}>
          {t('common.cancel')}
        </button>
      ) : null}
    </View>
  );
}
