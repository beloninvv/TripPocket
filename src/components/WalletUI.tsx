import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { addMonths, startOfMonth } from '../lib/date';
import { useTheme } from '../theme/ThemeProvider';

export function MonthNav({ month, onChange }: { month: number; onChange: (month: number) => void }) {
  const { t, i18n } = useTranslation();
  const current = startOfMonth(Date.now());
  const label = new Date(month).toLocaleDateString(i18n.language, { month: 'short', year: 'numeric' });
  return (
    <div className="tp-month">
      <button aria-label={t('walletUI.previous')} onClick={() => onChange(addMonths(month, -1))}>
        <Ionicons name="chevron-back" size={16} color="currentColor" />
      </button>
      <button aria-label={t('walletUI.current')} onClick={() => onChange(current)}>
        {label.replace(/\s*г\.$/, '')}
      </button>
      <button aria-label={t('walletUI.next')} disabled={month >= current} onClick={() => onChange(addMonths(month, 1))}>
        <Ionicons name="chevron-forward" size={16} color="currentColor" />
      </button>
    </div>
  );
}

export function WalletStyles() {
  const { colors: c, isDark } = useTheme();
  return <style>{`
    .tp-page {
      --paper:${c.background}; --ink:${c.text}; --surface:${c.surface};
      --sub:${c.textMuted}; --line:${c.border}; --wash:${c.surfaceAlt}; --accent:${c.primary};
      --soft:${c.primaryMuted}; --positive:${c.success}; --negative:${isDark ? '#ffa596' : '#b14339'};
      --on-accent:${c.onPrimary}; color-scheme:${isDark ? 'dark' : 'light'};
      flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; scrollbar-width:thin;
      font:16px/1.35 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;
      letter-spacing:-.02em; font-variant-numeric:tabular-nums; isolation:isolate;
      background:var(--paper); color:var(--ink); padding-top:env(safe-area-inset-top,0px);
    }
    .tp-page, .tp-page * { box-sizing:border-box }
    .tp-page :where(button, input, select) {
      font:inherit; letter-spacing:inherit; color:inherit; margin:0; border:0; padding:0;
      background:none; min-width:0;
    }
    .tp-page :where(button, select, summary) { cursor:pointer; touch-action:manipulation; -webkit-tap-highlight-color:transparent }
    .tp-page button:disabled { cursor:default; opacity:.35 }
    .tp-page button:active:not(:disabled) { opacity:.67 }
    .tp-page :focus-visible { outline:2px solid var(--accent); outline-offset:2px }
    .tp-page :where(h1,h2,h3,p) { margin:0 }
    .tp-content { width:100%; max-width:560px; margin:0 auto; padding:0 clamp(16px,5vw,24px) 36px }
    .tp-head { min-height:68px; display:flex; align-items:center; justify-content:space-between; gap:8px; padding:14px 0 9px; flex-wrap:wrap }
    .tp-head h1 { font-size:clamp(23px,6.8vw,29px); font-weight:600; letter-spacing:-.046em; line-height:1.16 }
    .tp-month { display:flex; align-items:center; color:var(--accent); margin-right:-7px; font-size:14px; font-weight:500 }
    .tp-month button { display:flex; align-items:center; justify-content:center; min-width:34px; min-height:40px }
    .tp-month button:nth-child(2)::first-letter { text-transform:uppercase }
    @media(prefers-reduced-motion:no-preference) {
      .tp-page button { transition:background-color .18s, color .18s, opacity .18s }
    }
  `}</style>;
}
