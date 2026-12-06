import { Alert, Platform } from 'react-native';

/**
 * Confirmations and notifications that work in a browser.
 *
 * `Alert.alert` is a no-op on React Native Web, so destructive flows (delete a
 * trip, fund, transaction, import, recalculate rates) must not rely on it.
 * This module uses the browser's native confirm/alert semantics on web and the
 * platform alert on native.
 */

export type ConfirmOptions = {
  title?: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
};

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  const { title, message, confirmLabel, cancelLabel, destructive } = options;
  if (Platform.OS === 'web') {
    const text = [title, message].filter(Boolean).join('\n\n');
    return Promise.resolve(window.confirm(text));
  }
  return new Promise<boolean>((resolve) => {
    Alert.alert(
      title ?? '',
      message,
      [
        { text: cancelLabel, style: 'cancel', onPress: () => resolve(false) },
        {
          text: confirmLabel,
          style: destructive ? 'destructive' : 'default',
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    );
  });
}

export type ToastDetail = {
  title: string;
  message?: string;
};

export const TOAST_EVENT = 'trippocket:toast';

/** A short, accessible notification. Never blocks the flow. */
export function notify(title: string, message?: string): void {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<ToastDetail>(TOAST_EVENT, { detail: { title, message } })
    );
    return;
  }
  Alert.alert(title, message ?? '');
}
