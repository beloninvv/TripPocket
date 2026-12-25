import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { FundRow, SphereRow, TemplateRow, TransactionType, TripRow } from '../db/types';
import { CURRENCIES, getCurrency } from '../lib/currencies';
import { formatDay, formatTime } from '../lib/date';
import { useTheme } from '../theme/ThemeProvider';
import { DateField } from './DateField';

type Props = {
  type: TransactionType;
  onType: (type: TransactionType) => void;
  amount: string;
  onAmount: (value: string) => void;
  currency: string;
  onCurrency: (code: string) => void;
  calculation: string | null;
  conversion: string | null;
  today: string;
  month: string;
  spheres: SphereRow[];
  sphereId: string | null;
  onSphere: (id: string) => void;
  trip: TripRow | null;
  inTrip: boolean;
  onTrip: () => void;
  funds: FundRow[];
  paymentFundId: string;
  onPaymentFund: (id: string) => void;
  personalShare: ReactNode;
  templates: TemplateRow[];
  onTemplate: (template: TemplateRow) => void;
  note: string;
  onNote: (value: string) => void;
  spentAt: number | null;
  onDate: (timestamp: number | null) => void;
  saving: boolean;
  canSave: boolean;
  saved: boolean;
  onSave: () => Promise<void>;
  children: ReactNode;
};

// Use the browser's own currency/sphere menus and date control on iOS and Android.
export function WebEntryForm(p: Props) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { colors, isDark } = useTheme();
  const [calendar, setCalendar] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const expense = p.type === 'expense';
  const fund = expense ? p.funds.find((f) => f.id === p.paymentFundId) : undefined;
  const sphere = p.spheres.find((s) => s.id === p.sphereId);
  const date = p.spentAt == null ? t('common.today') :
    formatDay(p.spentAt, i18n.language) + ' · ' + formatTime(p.spentAt, i18n.language);
  const icon = (name: keyof typeof Ionicons.glyphMap, color = colors.textMuted, size = 18) =>
    <Ionicons name={name} color={color} size={size} />;
  const variables = {
    '--ink': colors.text, '--sub': colors.textMuted, '--line': colors.border,
    '--accent': colors.primary, '--wash': colors.surfaceAlt, '--paper': colors.background,
    '--on-accent': colors.onPrimary, colorScheme: isDark ? 'dark' : 'light',
  } as CSSProperties;

  return (
    <section className="tp-entry" style={variables} aria-label={t('add.title')}>
      <style>{entryStyles}</style>
      <div className="entry-scroll">
        <fieldset disabled={p.saving}>
          <header>
            <h1>{t('add.title')}</h1>
            <button aria-expanded={calendar} aria-label={t(calendar ? 'add.closeDate' : 'common.dateTime')}
              onClick={() => setCalendar(!calendar)}>
              {icon('calendar-clear-outline', colors.primary, 16)} {date}
            </button>
          </header>
          {calendar && <div className="entry-calendar">
            <DateField label={t('common.dateTime')} value={p.spentAt} onChange={p.onDate}
              locale={i18n.language} mode="datetime" />
            <button onClick={() => setCalendar(false)}>{t('add.closeDate')}</button>
          </div>}
          <div className="entry-tabs">
            {(['expense', 'income'] as const).map((type) =>
              <button key={type} onClick={() => p.onType(type)} aria-pressed={p.type === type}>
                {t('common.' + type)}
              </button>)}
            {expense && !fund && <button className="entry-templates" aria-expanded={templatesOpen}
              onClick={() => p.templates.length ? setTemplatesOpen(!templatesOpen) : router.push('/templates')}>
              {icon('copy-outline', colors.primary, 16)}{t('templates.pick')}
            </button>}
          </div>
          {expense && !fund && templatesOpen && <div className="entry-options">
            {p.templates.map((tpl) => <button key={tpl.id} onClick={() => {
              p.onTemplate(tpl);
              setTemplatesOpen(false);
            }}>{tpl.name}</button>)}
            <button onClick={() => router.push('/templates')}>{t('add.editTemplates')}</button>
          </div>}

          {expense && <label className="entry-line entry-payment">
            {icon('wallet-outline', colors.primary)}{t('payment.source')}
            <strong>{fund?.name ?? t('payment.ordinary')}</strong>{icon('chevron-down', colors.primary, 15)}
            <select aria-label={t('payment.source')} value={p.paymentFundId} onChange={(e) => { p.onPaymentFund(e.target.value); setTemplatesOpen(false); }}>
              <option value="">{t('payment.ordinary')}</option>
              {p.funds.map((f) => <option key={f.id} value={f.id}>{f.name} · {f.currency}</option>)}
            </select>
          </label>}
          <div className="entry-amount">
            <input aria-label={t('common.amount')} inputMode="decimal" autoComplete="off" spellCheck={false}
              value={p.amount} placeholder={t('add.amountPlaceholder')} onChange={(e) => p.onAmount(e.target.value)}
              style={{ width: Math.max(1.05, p.amount.length * 0.57 + 0.35) + 'em',
                fontSize: p.amount.length > 10 ? 28 : p.amount.length > 6 ? 38 : undefined }} />
            <label>
              {p.currency} {!fund && icon('chevron-down', colors.primary, 15)}
              {!fund && <select aria-label={t('common.currency')} value={p.currency} onChange={(e) => p.onCurrency(e.target.value)}>
                {!getCurrency(p.currency) && <option value={p.currency}>{p.currency}</option>}
                {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} {c.symbol}</option>)}
              </select>}
            </label>
          </div>
          {(p.calculation || p.conversion) && <div className="entry-preview" aria-live="polite">
            {[p.calculation && '= ' + p.calculation, p.conversion && '≈ ' + p.conversion].filter(Boolean).join(' · ')}
          </div>}
          <div className="entry-math" onPointerDown={(event) => {
            // Pressing a math key should not close the phone's numeric keyboard.
            if (document.activeElement?.getAttribute('inputmode') === 'decimal') event.preventDefault();
          }}>
            {Object.entries({ '+': '+', '-': '−', '*': '×', '/': '÷' }).map(([op, label]) =>
              <button key={op} onClick={() => p.onAmount(p.amount + op)}>{label}</button>)}
            <button aria-label={t('add.backspace')} onClick={() => p.onAmount(p.amount.slice(0, -1))}>
              {icon('backspace-outline', colors.textMuted, 21)}
            </button>
          </div>

          {fund ? <div className="entry-fund-share">
            <div className="entry-fund-context">{icon('leaf-outline', colors.primary)} {t('payment.major')} <span>→</span> <strong>{fund.name}</strong></div>
            {p.personalShare}
          </div> : <div className="entry-categories" role="group" aria-label={t('add.pickCategory')}>{p.children}</div>}
          {expense && !fund && <label className="entry-line">
            {icon('layers-outline')}{t('add.sphere')}
            <strong>{sphere?.name}</strong>{icon('chevron-down', colors.primary, 15)}
            <select aria-label={t('add.sphere')} value={p.sphereId ?? ''} onChange={(e) => p.onSphere(e.target.value)}>
              {!sphere && <option value="" disabled>—</option>}
              {p.spheres.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>}
          <label className="entry-line">
            {icon('pencil-outline')}
            <input aria-label={t('common.note')} value={p.note} onChange={(e) => p.onNote(e.target.value)}
              placeholder={t(expense ? 'add.notePlaceholder' : 'add.incomeNote')} />
          </label>
          {expense && !fund && p.trip && <button className="entry-line entry-trip" role="switch" aria-checked={p.inTrip}
            onClick={p.onTrip}>
            {icon('airplane-outline')}
            <span>{t('add.linkTrip')}<small>{p.trip.name}</small></span>
            <i aria-hidden="true" />
          </button>}
          <div className="entry-totals" role="group" aria-label={t('add.totals')}>
            <span>{t('common.today')} <b>{p.today}</b></span>
            <span>{t('add.monthSpent')} <b>{p.month}</b></span>
          </div>
        </fieldset>
      </div>
      <footer>
        {p.saved && <button className="entry-saved" aria-live="polite" onClick={() => router.push('/expenses')}>
          {icon('checkmark-circle', colors.success)} {t('add.saved')} · {t('tabs.expenses')}
        </button>}
        <button className="entry-save" disabled={!p.canSave} aria-busy={p.saving}
          onClick={() => { setCalendar(false); void p.onSave(); }}>
          {p.saving ? t('common.loading') : t('common.save')}
        </button>
      </footer>
    </section>
  );
}

const entryStyles = `
.tp-entry {
  display:flex; flex:1; min-height:0; flex-direction:column; color:var(--ink); background:var(--paper);
  font: 16px -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;
  letter-spacing:-.02em; font-variant-numeric:tabular-nums;
  padding-top:env(safe-area-inset-top,0px); box-sizing:border-box;
}
.tp-entry .entry-scroll { overflow:auto; flex:1; min-height:0; overscroll-behavior:contain }
.tp-entry fieldset, .tp-entry footer {
  box-sizing:border-box; border:0; margin:0 auto; padding:0 clamp(16px,5vw,26px);
  width:100%; min-width:0; max-width:540px;
}
.tp-entry button, .tp-entry input, .tp-entry select {
  font:inherit; letter-spacing:inherit; padding:0; color:inherit; background:none; border:0; min-width:0;
}
.tp-entry button, .tp-entry select { cursor:pointer }
.tp-entry button, .tp-entry label { display:flex; align-items:center; gap:6px; position:relative }
.tp-entry button:active { opacity:.65 }
.tp-entry button:focus-visible, .tp-entry label:focus-within { outline:2px solid var(--accent); outline-offset:2px }
.tp-entry input { outline:none; caret-color:var(--accent) }
.tp-entry select { position:absolute; inset:0; width:100%; height:100%; opacity:0; font-size:16px }
.tp-entry header, .tp-entry .entry-tabs, .tp-entry .entry-amount, .tp-entry .entry-math {
  display:flex; align-items:center;
}
.tp-entry header { padding:18px 0 9px; gap:8px; justify-content:space-between; flex-wrap:wrap }
.tp-entry h1 { font-size:clamp(23px,6.8vw,29px); font-weight:600; letter-spacing:-.046em; margin:0 }
.tp-entry header button,.tp-entry .entry-calendar button { color:var(--accent); min-height:40px; font-size:14px }
.tp-entry .entry-tabs { gap:18px }
.tp-entry .entry-tabs button { font-size:15px; min-height:42px; color:var(--sub); border-bottom:2px solid transparent }
.tp-entry .entry-tabs button[aria-pressed=true] { border-color:var(--accent); color:var(--accent); font-weight:600 }
.tp-entry .entry-tabs .entry-templates { margin-left:auto; color:var(--accent); font-size:14px }
.tp-entry .entry-options { display:flex; flex-wrap:wrap; gap:6px; padding:10px 0 2px }
.tp-entry .entry-options button { background:var(--wash); font-size:14px; padding:9px 13px; border-radius:20px; overflow-wrap:anywhere }
.tp-entry .entry-options button:last-child { color:var(--accent) }
.tp-entry .entry-amount { margin:18px 0 0; justify-content:center; gap:8px; min-height:70px }
.tp-entry .entry-amount input { font-size:clamp(48px,14vw,60px); text-align:center; font-weight:500; letter-spacing:-.055em; max-width:calc(100% - 84px) }
.tp-entry .entry-amount input::placeholder { color:var(--ink); opacity:1 }
.tp-entry .entry-amount label { color:var(--accent); font-size:21px; font-weight:500; min-height:44px }
.tp-entry .entry-preview { font-size:14px; text-align:center; color:var(--sub); overflow-wrap:anywhere }
.tp-entry .entry-math { justify-content:center; gap:6px; margin:4px 0 15px }
.tp-entry .entry-math button { justify-content:center; height:40px; width:44px; color:var(--sub); font-size:21px; border-radius:14px }
.tp-entry .entry-math button:active { background:var(--wash) }
.tp-entry .entry-line.entry-payment { margin-top:10px; border-top:0; border-radius:17px; background:var(--wash); padding:0 12px }
.tp-entry .entry-fund-share { margin:0 0 20px }
.tp-entry .entry-fund-context { display:flex; align-items:center; gap:8px; padding:0 0 14px; font-size:14px; color:var(--sub); overflow-wrap:anywhere }
.tp-entry .entry-fund-share [role=button], .tp-entry .entry-fund-share button {
  min-height:42px; padding:9px 16px; border:1px solid var(--line); border-radius:24px;
  background:var(--paper); display:flex; align-items:center; justify-content:center;
}
.tp-entry .entry-fund-share input { padding:0 12px; min-height:46px; background:var(--paper); border:1px solid var(--line); border-radius:14px; font-size:16px }
.tp-entry .entry-fund-share input:focus { border-color:var(--accent) }
.tp-entry .entry-fund-context strong { color:var(--accent); font-weight:500 }
.tp-entry .entry-categories { margin:0 0 20px; overflow-wrap:anywhere }
.tp-entry .entry-categories > div > div { max-width:100% }
.tp-entry .entry-line { box-sizing:border-box; width:100%; min-height:51px; gap:10px; border-top:1px solid var(--line); font-size:15px }
.tp-entry .entry-line strong { margin-left:auto; color:var(--accent); font-weight:500; overflow-wrap:anywhere; text-align:right }
.tp-entry .entry-line input { flex:1; font-size:16px; height:46px }
.tp-entry .entry-line input::placeholder { color:var(--sub) }
.tp-entry .entry-trip { text-align:left; padding:8px 0 }
.tp-entry .entry-trip span { overflow-wrap:anywhere }
.tp-entry .entry-trip small { display:block; margin-top:3px; color:var(--sub); font-size:13px }
.tp-entry .entry-trip i { margin-left:auto; border-radius:18px; width:42px; flex:none; height:26px; background:var(--sub); padding:3px; box-sizing:border-box }
.tp-entry .entry-trip i::before { content:''; display:block; width:20px; height:20px; border-radius:50%; background:var(--paper) }
.tp-entry .entry-trip[aria-checked=true] i { background:var(--accent) }
.tp-entry .entry-trip[aria-checked=true] i::before { transform:translateX(16px) }
.tp-entry .entry-totals { border-top:1px solid var(--line); display:flex; flex-wrap:wrap; gap:8px 20px; padding:16px 0; color:var(--sub); font-size:13px }
.tp-entry .entry-totals b { color:var(--ink); font-weight:500; margin-left:3px }
.tp-entry footer { padding-block:8px 16px }
.tp-entry .entry-save { width:100%; min-height:50px; border-radius:28px; background:var(--accent); color:var(--on-accent); font-weight:600; justify-content:center }
.tp-entry .entry-save:disabled { opacity:.52; cursor:default }
.tp-entry .entry-saved { margin:0 auto 10px; color:var(--accent); font-size:14px }
@media (max-height:680px) {
  .tp-entry header { padding:6px 0 0 }
  .tp-entry .entry-amount { margin-top:4px }
  .tp-entry .entry-math { margin:0 0 8px }
}
`;
