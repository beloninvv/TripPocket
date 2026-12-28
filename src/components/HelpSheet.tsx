import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from 'expo-router';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from 'react-native';

import { useUpdateHold } from './WebPilotStatus';
import { sheetStyles } from './helpSheetStyles';

// Keep the sheet under the wallet's privacy cover. A native HTML dialog in
// the browser top layer would remain visible when the body is hidden.
export function HelpSheet({ title, children, onClose, dismissOutside = true }: {
  title: string; children: ReactNode; onClose: () => void; dismissOutside?: boolean;
}) {
  const { t } = useTranslation();
  const navigation = useNavigation();
  const layer = useRef<HTMLDivElement>(null);
  useUpdateHold(true);
  useEffect(() => navigation.addListener('blur', onClose), [navigation, onClose]);
  // On iOS the keyboard shrinks the visual viewport, not the layout viewport.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const resize = () => {
      if (!layer.current) return;
      layer.current.style.height = viewport.height + 'px';
      layer.current.style.top = viewport.offsetTop + 'px';
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
    };
  }, []);

  return <Modal transparent accessibilityLabel={title} onRequestClose={onClose}>
    <style>{sheetStyles}</style>
    <div className="tp-sheet" ref={layer} onClick={e => {
      if (dismissOutside && e.currentTarget === e.target) onClose();
    }}>
      <section className="tp-sheet-body">
        <header className="tp-sheet-head">
          <h2>{title}</h2>
          <button type="button" className="tp-sheet-close" aria-label={t('common.close')} onClick={onClose}>
            <Ionicons name="close" color="currentColor" size={23} />
          </button>
        </header>
        {children}
      </section>
    </div>
  </Modal>;
}
