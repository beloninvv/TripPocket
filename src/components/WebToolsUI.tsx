import { Ionicons } from '@expo/vector-icons';
import { type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CURRENCIES } from '../lib/currencies';
import { useTheme } from '../theme/ThemeProvider';

export function WebToolPage({ title, onClose, children }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return <section className="tp-page tp-tools" aria-label={title}>
    <style>{toolStyles}</style>
    <div className="tp-content">
      <header className="tp-head tools-head">
        <h1>{title}</h1>
        <button className="tools-close" aria-label={t('common.done')} onClick={onClose}>
          <Ionicons name="close" size={21} color={colors.textMuted} />
        </button>
      </header>
      {children}
    </div>
  </section>;
}

export function ToolIcon({ name, tone = 'accent' }: {
  name: keyof typeof Ionicons.glyphMap;
  tone?: 'accent' | 'positive' | 'muted';
}) {
  const { colors } = useTheme();
  return <span className={`tools-icon tools-icon-${tone}`} aria-hidden="true">
    <Ionicons name={name} size={20}
      color={tone === 'positive' ? colors.success : tone === 'muted' ? colors.textMuted : colors.primary} />
  </span>;
}

export function ToolCurrency({ label, value, onChange }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { colors } = useTheme();
  return <label className="tools-currency">
    <span>{label}</span>
    <span className="tools-currency-value">
      <strong>{value || '—'}</strong>
      <Ionicons name="chevron-down" size={15} color={colors.primary} />
    </span>
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      {!CURRENCIES.some((currency) => currency.code === value) && <option value={value}>{value || '—'}</option>}
      {CURRENCIES.map((currency) => <option key={currency.code} value={currency.code}>
        {currency.code} {currency.symbol}
      </option>)}
    </select>
  </label>;
}

export function ToolField({ label, value, onChange, placeholder, numeric = false, autoFocus = false, error }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  numeric?: boolean;
  autoFocus?: boolean;
  error?: string;
}) {
  const id = useId();
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  const showError = !!error && !focused;
  return <label className="tools-field" htmlFor={id}>
    <span>{label}</span>
    <input id={id} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      aria-invalid={showError} aria-describedby={showError ? id + '-error' : undefined}
      inputMode={numeric ? 'decimal' : 'text'} autoComplete="off" autoFocus={autoFocus} />
    {showError && <small id={id + '-error'} role="alert" style={{ color: colors.danger }}>{error}</small>}
  </label>;
}

export function ToolEmpty({ icon, children }: { icon: keyof typeof Ionicons.glyphMap; children: ReactNode }) {
  return <div className="tools-empty">
    <ToolIcon name={icon} tone="muted" />
    <p>{children}</p>
  </div>;
}

const toolStyles = `
.tp-tools .tools-head { flex-wrap:nowrap; gap:12px; padding-top:18px; padding-bottom:22px }
.tp-tools .tools-head h1 { font-size:clamp(23px,6.6vw,29px) }
.tp-tools .tools-close { display:flex; flex-shrink:0; align-items:center; justify-content:center;
  min-width:42px; min-height:42px; border-radius:50%; background:var(--wash) }
.tp-tools .tools-intro { color:var(--sub); font-size:14px; line-height:1.55; margin:-5px 0 23px; max-width:440px }
.tp-tools .tools-card { padding:18px; background:var(--surface); border:1px solid var(--line);
  border-radius:22px; display:flex; flex-direction:column; gap:18px; margin-bottom:24px; min-width:0 }
.tp-tools .tools-section-head { display:flex; align-items:center; gap:9px; margin:4px 0 13px }
.tp-tools .tools-section-head h2 { font-size:16px; font-weight:600; letter-spacing:-.025em }
.tp-tools .tools-count { font-size:12px; font-weight:600; min-width:23px; padding:3px 7px;
  color:var(--accent); background:var(--soft); border-radius:999px; text-align:center }
.tp-tools .tools-form-title { display:flex; gap:11px; align-items:center }
.tp-tools .tools-form-title h2 { font-size:17px; font-weight:600; letter-spacing:-.025em }
.tp-tools .tools-icon { display:flex; align-items:center; justify-content:center; width:42px;
  height:42px; flex-shrink:0; background:var(--soft); border-radius:14px }
.tp-tools .tools-icon-positive { background:var(--wash) }
.tp-tools .tools-icon-muted { background:var(--wash) }
.tp-tools .tools-chips { display:flex; flex-wrap:wrap; gap:7px; margin-bottom:22px }
.tp-tools .tools-chips button { display:flex; align-items:center; gap:6px; min-height:39px;
  padding:8px 13px; font-size:13px; line-height:1.3; border-radius:999px; background:var(--wash); color:var(--sub) }
.tp-tools .tools-chips button[aria-pressed=true] { background:var(--soft); color:var(--accent); font-weight:600 }
.tp-tools .tools-add { display:flex; gap:8px; align-items:stretch; margin-bottom:24px }
.tp-tools .tools-add input { flex:1; width:0; min-height:49px; padding:12px 15px; border:1px solid var(--line);
  border-radius:16px; background:var(--surface); font-size:16px }
.tp-tools input::placeholder { color:var(--sub); opacity:.75 }
.tp-tools .tools-add button { border-radius:16px; width:49px; display:flex; align-items:center; justify-content:center;
  background:var(--accent); color:var(--on-accent); flex-shrink:0 }
.tp-tools .tools-list { display:flex; flex-direction:column; border-top:1px solid var(--line); margin-bottom:24px }
.tp-tools .tools-item { display:flex; align-items:center; gap:12px; min-height:78px; padding:13px 0;
  border-bottom:1px solid var(--line); min-width:0 }
.tp-tools .tools-item-body { flex:1; min-width:0; overflow-wrap:anywhere }
.tp-tools .tools-item-name { display:block; font-size:15px; font-weight:500; line-height:1.4 }
.tp-tools .tools-item-sub { display:block; color:var(--sub); font-size:12px; margin-top:4px; line-height:1.5 }
.tp-tools .tools-item-amount { display:block; color:var(--accent); font-size:14px; font-weight:600; margin-top:5px }
.tp-tools .tools-delete { display:flex; align-items:center; justify-content:center; min-width:42px;
  min-height:44px; border-radius:13px; flex-shrink:0; color:var(--sub) }
.tp-tools .tools-delete:hover { background:var(--wash); color:var(--negative) }
.tp-tools .tools-empty { min-height:160px; display:flex; flex-direction:column; align-items:center; justify-content:center;
  gap:14px; padding:24px; text-align:center; color:var(--sub); font-size:14px; line-height:1.5;
  border:1px dashed var(--line); border-radius:20px; margin-bottom:24px }
.tp-tools .tools-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px }
.tp-tools .tools-field { display:flex; flex-direction:column; gap:8px; min-width:0 }
.tp-tools .tools-field > span, .tp-tools .tools-label { font-size:12px; line-height:1.4; color:var(--sub) }
.tp-tools .tools-field input { border:1px solid var(--line); border-radius:13px; background:var(--paper);
  width:100%; min-height:49px; padding:12px; font-size:16px }
.tp-tools .tools-field-group { display:flex; flex-direction:column; gap:10px; min-width:0 }
.tp-tools .tools-currency { display:flex; justify-content:space-between; align-items:center; position:relative;
  padding:13px 0; gap:12px; border-bottom:1px solid var(--line); min-height:49px; min-width:0 }
.tp-tools .tools-currency > span { color:var(--sub); font-size:14px }
.tp-tools .tools-currency .tools-currency-value { display:flex; align-items:center; gap:8px; color:var(--accent); font-size:15px; flex-shrink:0 }
.tp-tools .tools-currency strong { font-weight:600 }
.tp-tools .tools-currency select { position:absolute; inset:0; width:100%; opacity:0; cursor:pointer }
.tp-tools .tools-currency:focus-within { outline:2px solid var(--accent); outline-offset:3px; border-radius:8px }
.tp-tools .tools-primary { display:flex; justify-content:center; align-items:center; min-height:50px; width:100%;
  border-radius:15px; background:var(--accent); color:var(--on-accent); font-size:15px; font-weight:600; padding:12px 16px }
.tp-tools .tools-result { padding:25px 20px; border-radius:22px; background:var(--soft); color:var(--accent);
  display:flex; flex-direction:column; gap:10px; overflow-wrap:anywhere; margin:5px 0 22px }
.tp-tools .tools-result-label { font-size:12px; font-weight:500; opacity:.85 }
.tp-tools .tools-result-value { font-size:clamp(27px,8vw,40px); font-weight:600; letter-spacing:-.055em; line-height:1.2 }
.tp-tools .tools-result-note { font-size:12px; line-height:1.5; color:var(--sub) }
.tp-tools .tools-result-compact { padding:20px; margin:0 }
.tp-tools .tools-result-compact .tools-result-value { font-size:clamp(22px,6.2vw,30px); letter-spacing:-.04em }
.tp-tools .tools-amount { padding:22px 0 24px; border-bottom:1px solid var(--line) }
.tp-tools .tools-amount > label { display:block; color:var(--sub); font-size:13px; margin-bottom:13px }
.tp-tools .tools-amount > div { display:flex; align-items:baseline; gap:10px }
.tp-tools .tools-amount input { font-size:clamp(35px,10vw,50px); font-weight:500; letter-spacing:-.06em; width:100%; flex:1 }
.tp-tools .tools-amount span { color:var(--accent); font-size:18px; font-weight:500 }
.tp-tools .tools-exchange { margin:0 0 24px }
.tp-tools .tools-exchange-arrow { display:flex; align-items:center; justify-content:center; width:36px; height:36px;
  border-radius:50%; background:var(--wash); margin:7px 0 7px auto; color:var(--accent) }
.tp-tools .tools-warning { padding:14px; background:var(--wash); border-radius:14px; color:var(--sub); font-size:13px; line-height:1.5 }
.tp-tools .tools-link { display:inline-flex; align-items:center; gap:7px; color:var(--accent); font-size:13px; min-height:42px }
@media(max-width:350px) {
  .tp-tools .tools-card { padding:15px; gap:16px }
  .tp-tools .tools-grid { gap:9px }
  .tp-tools .tools-field > span { font-size:11px }
  .tp-tools .tools-item { gap:9px }
}
`;
