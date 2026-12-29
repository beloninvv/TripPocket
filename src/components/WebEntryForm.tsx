import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useContext, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { PaymentMethod, FundRow, SphereRow, TransactionType, TripRow } from '../db/types';
import { CURRENCIES, getCurrency } from '../lib/currencies';
import { formatDay, startOfDay, startOfMonth } from '../lib/date';
import { JournalTarget, type SavedEntry } from '../hooks/journalTarget';
import { useTheme } from '../theme/ThemeProvider';
import { useProductActivity } from '../providers/auth/MetricsProvider';
import type { ProductActivity } from '../services/productActivity';
import { ProfileButton } from './WalletUI';
import { DateField } from './DateField';
import { useUpdateHold } from './WebPilotStatus';

const amountCharacters = /^[0-9.,+*/()\s-]*$/;

function PilotNotice({ metrics }: { metrics: ProductActivity }) {
  const { t } = useTranslation();
  const shown = useSyncExternalStore(metrics.subscribe, metrics.notice, metrics.notice);
  if (!shown) return null;
  return (
    <aside className="entry-notice" data-testid="metrics-notice" aria-label={t('metrics.title')}>
      <strong>{t('metrics.notice')}</strong>
      <p>{t('metrics.summary')}</p>
      <div>
        <button type="button" data-testid="metrics-notice-dismiss"
          onClick={() => metrics.dismissNotice()}>{t('metrics.dismiss')}</button>
      </div>
    </aside>
  );
}

type Props = {
  type: TransactionType;
  onType: (type: TransactionType) => void;
  amount: string;
  invalidAmount: boolean;
  onAmount: (value: string) => void;
  currency: string;
  onCurrency: (code: string) => void;
  calculation: string | null;
  conversion: string | null;
  paymentMethod: PaymentMethod;
  onMethod: (method: PaymentMethod) => void;
  spheres: SphereRow[];
  sphereId: string | null;
  onSphere: (id: string) => void;
  trip: TripRow | null;
  inTrip: boolean;
  onTrip: () => void;
  funds: FundRow[];
  paymentFundId: string;
  onPaymentFund: (id: string) => void;
  note: string;
  onNote: (value: string) => void;
  spentAt: number | null;
  onDate: (timestamp: number | null) => void;
  saving: boolean;
  canSave: boolean;
  saved: SavedEntry | null;
  onOpenSaved: () => void;
  onSave: () => Promise<void>;
  children: ReactNode;
};

// Use the browser's own currency/sphere menus and date control on iOS and Android.
export function WebEntryForm(p: Props) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const journalTarget = useContext(JournalTarget);
  const metrics = useProductActivity();
  const { colors, isDark } = useTheme();
  const [calendar, setCalendar] = useState(false);
  const [dateValid, setDateValid] = useState(true);
  const [amountFocused, setAmountFocused] = useState(false);
  const [pasteRejected, setPasteRejected] = useState(false);
  const amountError = pasteRejected || (!amountFocused && p.invalidAmount);
  function closeCalendar() {
    // Dismiss an uncommitted invalid draft. The last valid date stays selected.
    setDateValid(true);
    setCalendar(false);
  }
  const amountInput = useRef<HTMLInputElement>(null);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const expense = p.type === 'expense';
  const fund = expense ? p.funds.find((f) => f.id === p.paymentFundId) : undefined;
  const sphere = p.spheres.find((s) => s.id === p.sphereId);
  const currentDay = p.spentAt == null || startOfDay(p.spentAt) === startOfDay(Date.now());
  const previousDay = p.spentAt != null && startOfDay(p.spentAt) === startOfDay(yesterday.getTime());
  const chosen = new Date(p.spentAt ?? Date.now());
  const saved = !p.amount && !p.note && !calendar ? p.saved : null;
  let receipt = t('add.saved');
  if (saved && startOfMonth(saved.spentAt) !== startOfMonth(Date.now())) {
    const month = new Date(saved.spentAt).toLocaleDateString(i18n.language, { month: 'long', year: 'numeric' });
    receipt = t('add.savedFor', { month: month.replace(/\s*г\.$/, '') });
  } else if (saved && startOfDay(saved.spentAt) > startOfDay(Date.now())) {
    const date = new Date(saved.spentAt).toLocaleDateString(i18n.language, { day: 'numeric', month: 'long' });
    receipt = t('add.savedOn', { date });
  }
  const date = currentDay ? t('common.today') : previousDay ? t('add.yesterday') :
    chosen.getFullYear() === new Date().getFullYear() ? formatDay(chosen.getTime(), i18n.language) :
    chosen.toLocaleDateString(i18n.language, { day: '2-digit', month: '2-digit', year: '2-digit' });
  const icon = (name: keyof typeof Ionicons.glyphMap, color = colors.textMuted, size = 18) =>
    <Ionicons name={name} color={color} size={size} />;
  const [calculator, setCalculator] = useState(false);
  useUpdateHold(calendar || calculator || pasteRejected);
  // Keep the draft blocked until the user explicitly picks another source.
  const missingFund = expense && !!p.paymentFundId && !fund;
  const payment = missingFund ? '' : fund ? 'fund:' + fund.id : p.paymentMethod;
  function mathKey(operator: string) {
    setPasteRejected(false);
    const input = amountInput.current;
    if (!input || input !== document.activeElement) {
      p.onAmount(operator ? p.amount + operator : p.amount.slice(0, -1));
      return;
    }
    // Keep the numeric keyboard open and respect a cursor or selection in
    // the middle of an expression. An empty operator is the backspace key.
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    const from = !operator && start === end ? Math.max(0, start - 1) : start;
    input.setRangeText(operator, from, end, 'end');
    p.onAmount(input.value);
  }
  function changePayment(next: string) {
    if (next === 'cash' || next === 'card') {
      p.onPaymentFund('');
      p.onMethod(next);
    } else {
      p.onPaymentFund(next.slice('fund:'.length));
    }
  }

  return (
    <section className="tp-entry" style={{ colorScheme: isDark ? 'dark' : 'light' }} aria-label={t('add.title')}>
      <style>{entryStyles}</style>
      <div className="entry-scroll">
        <fieldset disabled={p.saving}>
          <header>
            <h1>{t('add.title')}</h1>
            <button className="entry-date" aria-expanded={calendar} aria-label={t(calendar ? 'add.closeDate' : 'common.dateTime')}
              onClick={() => calendar ? closeCalendar() : setCalendar(true)}>
              {icon('calendar-clear-outline', colors.text, 16)} {date}
            </button>
            <ProfileButton />
          </header>
          {metrics && <PilotNotice metrics={metrics} />}
          {calendar && <div className="entry-calendar">
            <div className="entry-days">
              <button aria-pressed={dateValid && currentDay} onClick={() => { p.onDate(null); closeCalendar(); }}>
                {t('common.today')}
              </button>
              <button aria-pressed={dateValid && previousDay} onClick={() => {
                const day = new Date();
                day.setDate(day.getDate() - 1);
                p.onDate(day.getTime());
                closeCalendar();
              }}>{t('add.yesterday')}</button>
            </div>
            <DateField label={t('add.chooseDate')} value={p.spentAt ?? Date.now()} onChange={p.onDate}
              clearable={false} locale={i18n.language} mode="datetime" onValidityChange={setDateValid} />
            <button className="entry-date-done" onClick={closeCalendar}>{t(dateValid ? 'common.done' : 'common.cancel')}</button>
          </div>}
          <div className="entry-card">
            <div className="entry-tabs">
              {(['expense', 'income'] as const).map((type) =>
                <button key={type} onClick={() => p.onType(type)} aria-pressed={p.type === type}>
                  {t('common.' + type)}
                </button>)}
            </div>
            <div className="entry-amount" onClick={event => {
              if (event.target === event.currentTarget) amountInput.current?.focus();
            }}>
              <input ref={amountInput} aria-label={t('common.amount')} inputMode="decimal" enterKeyHint="done" autoComplete="off" spellCheck={false}
                aria-invalid={amountError} aria-describedby={amountError ? 'entry-amount-error' : undefined}
                onFocus={() => setAmountFocused(true)} onBlur={() => setAmountFocused(false)}
                onPaste={event => {
                  // Single-line inputs strip line breaks before onChange, e.g.
                  // two copied cells "12\n34" can otherwise become 1234.
                  const text = event.clipboardData.getData('text/plain').trim();
                  const reject = /[\r\n\t]/.test(text) || !amountCharacters.test(text);
                  if (reject) event.preventDefault();
                  setPasteRejected(reject);
                }}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}
                value={p.amount} placeholder={t('add.amountPlaceholder')} onChange={e => {
                  // Reject the whole edit so pasted text cannot silently change the amount.
                  if (amountCharacters.test(e.target.value)) {
                    setPasteRejected(false);
                    p.onAmount(e.target.value);
                  }
                }}
                style={{ width: Math.max(1.05, p.amount.length * 0.57 + 0.35) + 'em',
                  fontSize: p.amount.length > 6
                    ? `clamp(16px, calc(var(--amount-width) / ${p.amount.length} / .58), ${p.amount.length > 10 ? 28 : 38}px)`
                    : undefined }} />
              <label>
                {p.currency === 'RUB' ? '₽' : p.currency} {!fund && icon('chevron-down', colors.primary, 15)}
                {!fund && <select aria-label={t('common.currency')} value={p.currency} onChange={(e) => p.onCurrency(e.target.value)}>
                  {!getCurrency(p.currency) && <option value={p.currency}>{p.currency}</option>}
                  {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} {c.symbol}</option>)}
                </select>}
              </label>
            </div>
            {amountError && <div id="entry-amount-error" className="entry-preview" role="alert" style={{ color: colors.danger }}>
              {t(pasteRejected ? 'add.rejectedPaste' : 'add.invalidAmount')}
            </div>}
            {!pasteRejected && !p.invalidAmount && (p.calculation || p.conversion) && <div className="entry-preview" aria-live="polite">
              {[p.calculation && '= ' + p.calculation, p.conversion && '≈ ' + p.conversion].filter(Boolean).join(' · ')}
            </div>}
            <div className="entry-pay-row">
              {expense && <label className="entry-payment">
                {fund ? icon('wallet-outline') : p.paymentMethod === 'card'
                  ? <i className="entry-bank" aria-hidden="true" /> : icon('cash-outline')}
                <strong>{missingFund ? t('funds.choosePayment') : fund?.name ?? t(`payment.${p.paymentMethod}`)}</strong>{icon('chevron-down', colors.text, 16)}
                <select aria-label={t('payment.source')} value={payment} onChange={(e) => changePayment(e.target.value)}>
                  {missingFund && <option value="" disabled>{t('funds.choosePayment')}</option>}
                  <option value="card">{t('payment.card')}</option>
                  <option value="cash">{t('payment.cash')}</option>
                  {p.funds.length > 0 && <optgroup label={t('tabs.funds')}>
                    {p.funds.map((f) => <option key={f.id} value={'fund:' + f.id}>{f.name} · {f.currency}</option>)}
                  </optgroup>}
                </select>
              </label>}
              <button className="entry-calculator" aria-label={t('payment.calculator')} aria-expanded={calculator}
                onPointerDown={event => {
                  if (document.activeElement === amountInput.current) event.preventDefault();
                }}
                onClick={() => setCalculator(!calculator)}>{icon('calculator-outline', colors.text, 21)}</button>
            </div>
            {missingFund && <div role="alert" className="entry-preview">{t('funds.unavailable')}</div>}
            {calculator && <div className="entry-math" onPointerDown={(event) => {
                // Pressing a math key should not close the phone's numeric keyboard.
                if (document.activeElement === amountInput.current) event.preventDefault();
            }}>
              {Object.entries({ '+': '+', '-': '−', '*': '×', '/': '÷' }).map(([op, label]) =>
                <button key={op} onClick={() => mathKey(op)}>{label}</button>)}
              <button aria-label={t('add.backspace')} onClick={() => mathKey('')}>
                {icon('backspace-outline', colors.textMuted, 21)}
              </button>
            </div>}
          </div>
          <div className="entry-choice">
            {expense && !fund && <label className="entry-sphere">
              <strong>{sphere?.name}</strong>{icon('chevron-down', colors.text, 16)}
              <select aria-label={t('add.sphere')} value={p.sphereId ?? ''} onChange={(e) => p.onSphere(e.target.value)}>
                {!sphere && <option value="" disabled>—</option>}
                {p.spheres.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>}
          </div>
          {fund ? <div className="entry-fund-context">
            {icon('leaf-outline', colors.primary)} {t('payment.major')} <span>→</span> <strong>{fund.name}</strong>
          </div> : <div className="entry-categories" role="group" aria-label={t('add.pickCategory')}>{p.children}</div>}
          <div className="entry-details">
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
          </div>
        </fieldset>
      </div>
      <footer>
        {saved && <button className="entry-saved" aria-live="polite" onClick={() => {
          if (journalTarget) journalTarget.current = saved;
          p.onOpenSaved();
          router.push('/expenses');
        }}>
          {icon('checkmark-circle', colors.success)}
          <span>{receipt} · {t('tabs.expenses')}</span>
        </button>}
        <button className="entry-save" disabled={!p.canSave || !dateValid || pasteRejected} aria-busy={p.saving}
          onClick={() => { setCalendar(false); setCalculator(false); void p.onSave(); }}>
          {p.saving ? t('common.loading') : t('common.save')}
        </button>
      </footer>
    </section>
  );
}

const entryStyles = `
.tp-entry {
  display:flex; flex:1; min-height:0; flex-direction:column; color:var(--ink); background:var(--paper);
  background-image:linear-gradient(to bottom,var(--paper),transparent 48px),
    radial-gradient(ellipse 75% 38% at 20% 12%,color-mix(in srgb,var(--accent) 15%,transparent),transparent),
    radial-gradient(ellipse 65% 35% at 98% 38%,color-mix(in srgb,var(--accent) 6%,transparent),transparent);
  font: 16px -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;
  letter-spacing:-.02em; font-variant-numeric:tabular-nums;
  box-sizing:border-box;
}
.tp-entry .entry-scroll { overflow:auto; flex:1; min-height:0; overscroll-behavior:contain }
.tp-entry fieldset, .tp-entry footer {
  box-sizing:border-box; border:0; margin:0 auto; padding:0 clamp(16px,5vw,26px);
  width:100%; min-width:0; max-width:540px;
}
/* Chromium can collapse the amount controls if the row itself is the query container
   when switching between a card and a fund. Measure from the stable form instead. */
.tp-entry .entry-scroll > fieldset { container-type:inline-size; --card-inset:10px }
.tp-entry :where(button, input, select) {
  font:inherit; letter-spacing:inherit; padding:0; color:inherit; background:none; border:0; min-width:0;
}
.tp-entry button, .tp-entry select { cursor:pointer }
.tp-entry button, .tp-entry label { display:flex; align-items:center; gap:6px; position:relative }
.tp-entry button:active { opacity:.65 }
.tp-entry button:focus-visible, .tp-entry label:focus-within { outline:2px solid var(--accent); outline-offset:2px }
.tp-entry input { outline:none; caret-color:var(--accent) }
.tp-entry select { position:absolute; inset:0; width:100%; height:100%; opacity:0; font-size:16px }
.tp-entry header,.tp-entry .entry-tabs,.tp-entry .entry-amount,.tp-entry .entry-math,.tp-entry .entry-pay-row,
.tp-entry .entry-choice { display:flex; align-items:center; gap:8px }
.tp-entry header { padding:15px 0 14px; flex-wrap:wrap }
.tp-entry h1 { font-size:clamp(24px,7.8vw,32px); font-weight:680; letter-spacing:-.05em; margin:0 auto 0 0 }
.tp-entry .entry-notice { margin-bottom:14px; padding:16px 16px 5px; background:var(--surface); border-radius:20px; box-shadow:var(--depth); font-size:16px; line-height:1.35 }
.tp-entry .entry-notice p { margin:5px 0 2px; font-size:15px; line-height:1.4 }
.tp-entry .entry-notice div { display:flex; justify-content:flex-end }
.tp-entry .entry-notice button { min-height:44px; color:var(--accent); font-size:16px; font-weight:600 }
.tp-entry .entry-calendar { padding:14px 16px 4px; background:var(--surface); margin-bottom:12px; border-radius:22px; box-shadow:var(--depth) }
.tp-entry .entry-calendar button { justify-content:center; min-height:44px; font-size:16px }
.tp-entry .entry-days { display:flex; background:var(--wash); padding:3px; border-radius:24px; margin-bottom:14px }
.tp-entry .entry-days button { flex:1; border-radius:22px }
.tp-entry .entry-days button[aria-pressed=true] { background:var(--surface); color:var(--accent); font-weight:600; box-shadow:var(--depth) }
.tp-entry .entry-date-done { width:100%; color:var(--accent); font-weight:600 }
.tp-entry .entry-card {
  background:linear-gradient(145deg,color-mix(in srgb,var(--surface) 72%,transparent),color-mix(in srgb,var(--surface) 28%,transparent));
  padding:var(--card-inset); border-radius:26px; box-shadow:inset 0 0 0 1px var(--hair),var(--depth)
}
.tp-entry .entry-tabs { border-radius:24px; padding:4px; background:color-mix(in srgb,var(--ink) 7%,transparent) }
.tp-entry .entry-tabs button { font-size:16px; flex:1; min-height:37px; justify-content:center; color:var(--sub); font-weight:520; border-radius:24px }
.tp-entry .entry-tabs button[aria-pressed=true] { background:var(--surface); color:var(--ink); font-weight:610; box-shadow:0 1px 5px #0001 }
.tp-entry .entry-date,.tp-entry .entry-chips button,.tp-entry .entry-payment,.tp-entry .entry-calculator {
  min-height:42px; font-size:15px; padding:0 13px; border-radius:24px; font-weight:500;
  background:var(--glass); box-shadow:inset 0 1px 1px var(--hair),inset 0 0 0 .7px var(--line),var(--depth);
  backdrop-filter:blur(16px) saturate(150%); -webkit-backdrop-filter:blur(16px) saturate(150%)
}
.tp-entry .entry-pay-row { justify-content:center }
.tp-entry .entry-payment { flex:1; min-width:0; justify-content:center; font-size:16px }
.tp-entry .entry-payment strong { overflow-wrap:anywhere; font-weight:550 }
.tp-entry .entry-bank { background:linear-gradient(135deg,#102c6b,#319dff); width:29px; height:19px; border-radius:5px; position:relative; overflow:hidden; flex:none }
.tp-entry .entry-bank:before { content:''; position:absolute; border:1px solid #fffa; width:27px; height:27px; border-radius:50%; top:-5px; left:12px; box-shadow:0 0 0 3px #ffffff38,0 0 0 6px #ffffff24 }
.tp-entry .entry-bank:after { content:''; position:absolute; width:6px; height:4px; border-radius:1px; background:#fff0bd; top:5px; left:4px }
.tp-entry .entry-calculator { width:42px; justify-content:center; flex:none; padding:0 }
.tp-entry .entry-calculator[aria-expanded=true] { background:var(--soft) }
.tp-entry .entry-choice { flex-wrap:wrap; justify-content:space-between; margin:15px 0 8px }
.tp-entry .entry-sphere { min-height:40px; font-size:19px; max-width:100%; overflow-wrap:anywhere }
.tp-entry .entry-sphere strong { font-weight:620 }
.tp-entry .entry-chips { display:flex; flex-wrap:wrap; gap:8px 7px }
.tp-entry .entry-chips button { max-width:100%; overflow-wrap:anywhere; padding-block:6px }
.tp-entry .entry-chips button[aria-pressed=true] { background:var(--accent); color:var(--on-accent); box-shadow:none }
.tp-entry .entry-details { background:var(--surface); padding:0 15px; border-radius:22px; box-shadow:var(--depth); margin-bottom:12px }
.tp-entry .entry-amount { cursor:text; justify-content:center; min-height:94px }
.tp-entry .entry-amount input {
  --currency-space:84px; --amount-width:calc(100cqw - 2 * var(--card-inset) - var(--currency-space));
  font-size:clamp(48px,14vw,60px); text-align:center; font-weight:500; letter-spacing:-.055em; max-width:calc(100% - var(--currency-space))
}
.tp-entry .entry-amount input::placeholder { color:var(--ink); opacity:1 }
.tp-entry .entry-amount label { color:var(--accent); font-size:21px; font-weight:500; min-height:44px }
.tp-entry .entry-preview { margin:-6px 0 12px; font-size:15px; text-align:center; color:var(--sub); overflow-wrap:anywhere }
.tp-entry .entry-math { justify-content:center; gap:6px; margin:8px 0 0 }
.tp-entry .entry-math button { justify-content:center; height:40px; width:44px; color:var(--sub); font-size:21px; border-radius:14px }
.tp-entry .entry-math button:active { background:var(--wash) }
.tp-entry .entry-fund-context { display:flex; align-items:center; gap:8px; padding-bottom:20px; font-size:14px; color:var(--sub); overflow-wrap:anywhere }
.tp-entry .entry-fund-context strong { color:var(--accent); font-weight:500 }
.tp-entry .entry-categories { margin:0 0 20px; overflow-wrap:anywhere }
.tp-entry .entry-line { box-sizing:border-box; width:100%; min-height:51px; gap:10px; font-size:16px }
.tp-entry .entry-line input { flex:1; font-size:16px; height:46px }
.tp-entry .entry-line input::placeholder { color:var(--sub) }
.tp-entry .entry-trip { text-align:left; padding:8px 0; border-top:1px solid var(--line) }
.tp-entry .entry-trip span { overflow-wrap:anywhere }
.tp-entry .entry-trip small { display:block; margin-top:3px; color:var(--sub); font-size:13px }
.tp-entry .entry-trip i { margin-left:auto; border-radius:18px; width:42px; flex:none; height:26px; background:var(--wash); padding:3px; box-sizing:border-box }
.tp-entry .entry-trip i::before { content:''; display:block; width:20px; height:20px; border-radius:50%; background:#fff; box-shadow:0 1px 4px #0002 }
.tp-entry .entry-trip[aria-checked=true] i { background:var(--accent) }
.tp-entry .entry-trip[aria-checked=true] i::before { transform:translateX(16px) }
.tp-entry footer { padding-block:8px 12px }
.tp-entry .entry-save { width:100%; min-height:51px; font-size:17px; border-radius:28px; background:var(--accent); color:var(--on-accent); font-weight:600; justify-content:center }
.tp-entry .entry-save:disabled { opacity:.52; cursor:default }
.tp-entry .entry-saved { margin:0 auto; padding:6px; min-height:44px; max-width:100%; color:var(--accent); font-size:15px; line-height:1.3 }
@media (max-width:370px) {
  .tp-entry .entry-date { font-size:14px; padding:0 10px }
  .tp-entry .entry-date > div { display:none }
  .tp-entry .entry-chips button { padding-inline:10px }
  .tp-entry .entry-sphere { font-size:17px }
}
@media (max-height:680px) {
  .tp-entry header { padding:6px 0 0 }
  .tp-entry .entry-amount { margin-top:4px }
  .tp-entry .entry-math { margin:0 0 8px }
}
@media (orientation:landscape) and (max-height:360px) {
  .tp-entry .entry-amount { min-height:64px; margin-top:0 }
  .tp-entry .entry-amount input { font-size:40px; min-height:44px }
}
`;
