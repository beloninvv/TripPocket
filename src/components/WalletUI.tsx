import { useEffect } from 'react';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { addMonths, startOfMonth } from '../lib/date';
import { useTheme } from '../theme/ThemeProvider';

export function MonthNav({ month, lastDate, onChange }: {
  month: number; lastDate: number | null | undefined; onChange: (month: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const current = startOfMonth(Date.now());
  const last = lastDate != null && lastDate > current ? startOfMonth(lastDate) : current;
  // An empty wallet has a null boundary. While a new range is loading,
  // undefined must not send a jump to a future entry back to this month.
  useEffect(() => {
    if (lastDate !== undefined && month > last) onChange(last);
  }, [lastDate, month, last, onChange]);
  const label = new Date(month).toLocaleDateString(i18n.language, { month: 'short', year: 'numeric' });
  return (
    <div className="tp-month">
      <button aria-label={t('walletUI.previous')} onClick={() => onChange(addMonths(month, -1))}>
        <Ionicons name="chevron-back" size={16} color="currentColor" />
      </button>
      <button aria-label={t('walletUI.current')} onClick={() => onChange(current)}>
        {label.replace(/\s*г\.$/, '')}
      </button>
      <button aria-label={t('walletUI.next')} disabled={lastDate === undefined || month >= last} onClick={() => onChange(addMonths(month, 1))}>
        <Ionicons name="chevron-forward" size={16} color="currentColor" />
      </button>
    </div>
  );
}

export function ProfileButton() {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <button className="tp-profile" type="button" aria-label={t('tabs.settings')} onClick={() => router.push('/settings')}>
      <Ionicons name="person-outline" size={20} color="currentColor" />
    </button>
  );
}

export function WalletStyles() {
  const { colors: c, isDark } = useTheme();
  return <style>{`
    /* Protect every route, including native-style modal headers. */
    #root {
      box-sizing:border-box;
      padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) 0 env(safe-area-inset-left,0px);
    }
    .tp-page, .tp-entry, .tp-dock-wrap, .tp-sheet {
      --paper:${c.background}; --ink:${c.text}; --surface:${c.surface};
      --sub:${c.textMuted}; --line:${c.border}; --wash:${c.surfaceAlt}; --accent:${c.primary};
      --soft:${c.primaryMuted}; --positive:${c.success}; --negative:${isDark ? '#ffa596' : '#b14339'};
      --on-accent:${c.onPrimary}; color-scheme:${isDark ? 'dark' : 'light'};
      --glass:${isDark ? '#24262BDF' : '#FFFFFFCB'}; --hair:${isDark ? '#FFFFFF17' : '#FFFFFFE0'};
      --depth:0 1px 3px #0e142409, 0 3px 12px #0e142405;
    }
    .tp-dock-wrap {
      background:var(--paper); padding:7px 8px max(10px,env(safe-area-inset-bottom,0px));
      flex:none; color:var(--ink); box-sizing:border-box;
    }
    .tp-dock {
      max-width:540px; margin:auto; display:flex; background:var(--glass); padding:5px; border-radius:36px;
      backdrop-filter:blur(20px) saturate(155%); -webkit-backdrop-filter:blur(20px) saturate(155%);
      box-shadow:inset 0 1px 1px var(--hair),0 0 0 .7px var(--line),0 3px 16px #0a162411;
    }
    .tp-dock button {
      flex:1; min-width:0; display:grid; justify-items:center; gap:3px; border:0; padding:6px 0;
      cursor:pointer; border-radius:28px; background:none; color:var(--sub); touch-action:manipulation;
      font:500 clamp(11px,3.38vw,12px)/1.25 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;
      letter-spacing:-.02em; -webkit-tap-highlight-color:transparent;
    }
    .tp-dock button[aria-selected=true] { background:var(--soft); color:var(--accent); font-weight:600 }
    .tp-head-actions { display:flex; align-items:center; gap:8px }
    .tp-page button.tp-profile,.tp-entry button.tp-profile {
      display:flex; justify-content:center; align-items:center; width:40px; height:40px; flex:none;
      padding:0; border-radius:50%; background:var(--glass); color:var(--ink); border:0;
      box-shadow:inset 0 1px 1px var(--hair),inset 0 0 0 .8px var(--line),var(--depth);
    }
    .tp-page {
      flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; scrollbar-width:thin;
      font:16px/1.35 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;
      letter-spacing:-.02em; font-variant-numeric:tabular-nums; isolation:isolate;
      background:var(--paper); color:var(--ink);
    }
    .tp-page, .tp-page * { box-sizing:border-box }
    .tp-page :where(button:not([role=button]), input, select) {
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
    .tp-head h1 { font-size:clamp(26px,8vw,32px); font-weight:680; letter-spacing:-.046em; line-height:1.16 }
    .tp-page button.tp-how {
      display:inline-flex; gap:6px; align-items:center; justify-content:center;
      color:var(--accent); font-size:15px; font-weight:520; min-height:44px;
    }
    .tp-page .tp-content > button.tp-how { display:flex; margin:-7px 0 12px }
    .tp-page :is(.fund-empty,.tp-trip-empty-copy) button.tp-how { margin:6px auto 0; display:flex }
    .tp-month { display:flex; align-items:center; color:var(--accent); margin-right:-7px; font-size:14px; font-weight:500 }
    .tp-month button { display:flex; align-items:center; justify-content:center; min-width:34px; min-height:40px }
    .tp-month button:nth-child(2)::first-letter { text-transform:uppercase }
    /* A landscape keyboard can leave less height than the fixed header and actions. */
    @media(max-height:255px) {
      #root :is(.tp-entry,.tp-trip-form,.tp-edit-entry) {
        display:block; overflow:auto; overscroll-behavior:contain;
      }
      #root :is(.entry-scroll,.trip-form-scroll,.edit-entry-scroll) { overflow:visible }
    }
    @media(prefers-reduced-motion:no-preference) {
      .tp-page button { transition:background-color .18s, color .18s, opacity .18s }
    }
  `}</style>;
}
