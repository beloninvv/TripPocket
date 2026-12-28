import { Ionicons } from '@expo/vector-icons';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { HelpSheet } from './HelpSheet';

type Result = 'copied' | 'manual' | 'shareFailed' | 'shared';

// Keep drafts in memory for this sheet only. Share and copy must both be
// initiated by the user, and only include the text visible in the field.
export function WebFeedback({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>();
  const canShare = typeof navigator.share === 'function';
  const disabled = !text.trim() || busy;

  async function send(share: boolean) {
    if (disabled) return;
    setBusy(true);
    setResult(undefined);
    try {
      if (share) {
        await navigator.share({ text });
        setResult('shared');
      } else {
        await navigator.clipboard.writeText(text);
        setResult('copied');
      }
    } catch (error) {
      if (!share) {
        field.current?.focus();
        field.current?.select();
        setResult('manual');
      } else if (!(error && typeof error === 'object' && 'name' in error && error.name === 'AbortError')) {
        setResult('shareFailed');
      }
    } finally {
      setBusy(false);
    }
  }

  return <HelpSheet title={t('feedback.title')} onClose={onClose} dismissOutside={!text}>
    <style>{feedbackStyles}</style>
    <p>{t(canShare ? 'feedback.recipient' : 'feedback.paste')}</p>
    <label className="feedback-message">
      {t('feedback.prompt')}
      <textarea ref={field} rows={5} value={text} readOnly={busy}
        placeholder={t('feedback.placeholder')}
        onChange={event => { setText(event.target.value); setResult(undefined); }} />
    </label>
    <p className="sheet-tip">{t('feedback.privacy')}</p>
    <div className="sheet-actions">
      {canShare && <button type="button" aria-label={t('feedback.share')} className="sheet-main" disabled={disabled} onClick={() => void send(true)}>
        <Ionicons name="share-outline" size={21} color="currentColor" />{t('feedback.share')}
      </button>}
      <button type="button" aria-label={t('feedback.copy')} className={canShare ? 'sheet-link' : 'sheet-main'} disabled={disabled} onClick={() => void send(false)}>
        <Ionicons name="copy-outline" size={19} color="currentColor" />{t('feedback.copy')}
      </button>
    </div>
    <div className="feedback-result" role="status">{result && t('feedback.' + result)}</div>
  </HelpSheet>;
}

const feedbackStyles = `
.tp-sheet .feedback-message { display:block; font-size:16px; font-weight:600; margin:18px 0 10px }
.tp-sheet .feedback-message textarea {
  display:block; background:var(--paper); color:var(--ink); width:100%; min-height:82px;
  max-height:32dvh; padding:13px 15px; border:1px solid var(--line); margin-top:9px; resize:vertical;
  border-radius:17px; font-weight:400; font-size:16px; line-height:1.45;
}
.tp-sheet .feedback-message textarea::placeholder { color:var(--sub); opacity:1 }
.tp-sheet .feedback-result:not(:empty) { font-size:15px; text-align:center; margin-top:10px; color:var(--sub) }
`;
