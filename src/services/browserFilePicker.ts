/**
 * A file provider may return focus before delivering `change` (notably iOS
 * Files/iCloud). Only the input's actual `cancel` event means cancellation.
 */
export function pickJsonFile(onReadStart?: () => void): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.style.display = 'none';
    let settled = false;
    let reading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      input.removeEventListener('change', onChange);
      input.removeEventListener('cancel', onCancel);
      input.remove();
    };
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const fail = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('BACKUP_FILE_READ_FAILED'));
    };
    const onCancel = () => {
      if (!reading) finish(null);
    };
    const onChange = () => {
      if (reading || settled) return;
      const file = input.files?.[0];
      if (!file) { finish(null); return; }
      reading = true;
      onReadStart?.();
      // A stalled cloud provider must produce a visible error, never start a
      // late import after the UI has already reported failure.
      timer = setTimeout(fail, 60_000);
      void file.text().then(finish, fail);
    };
    input.addEventListener('cancel', onCancel);
    input.addEventListener('change', onChange);
    document.body.appendChild(input);
    try { input.click(); } catch { fail(); }
  });
}
