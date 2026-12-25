import { getDb } from '../db';
import {
  parseBackup,
  type BackupV1,
  type BackupV2,
  type ImportResult,
  type ImportOptions,
} from './backupImport';
import { reviewAndImport } from './backupReview';
import { buildCsv, buildJson } from './backupData';
import { assertWriteIdentity, captureWriteIdentity } from './accountGuard';
import { pickJsonFile } from './browserFilePicker';

/** Browser file download via Blob; never uses Expo FileSystem on web. */
function download(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Give the browser a moment to start the download before revoking.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function exportCsv(): Promise<void> {
  const content = await buildCsv();
  const stamp = new Date().toISOString().slice(0, 10);
  download(`trippocket-${stamp}.csv`, content, 'text/csv;charset=utf-8');
}

export async function exportJson(): Promise<void> {
  const content = await buildJson();
  const stamp = new Date().toISOString().slice(0, 10);
  download(`trippocket-backup-${stamp}.json`, content, 'application/json');
}

/**
 * Explicit user import into the currently opened account. The caller must review
 * the selected file and approve the replacement. Returns null on cancel.
 */
export async function importJson(options: ImportOptions = {}): Promise<ImportResult | null> {
  const identity = captureWriteIdentity();
  options.onPhase?.('choosing');
  const content = await pickJsonFile(() => options.onPhase?.('reading'));
  if (content == null) return null;

  let data: BackupV1 | BackupV2;
  try {
    data = parseBackup(content);
  } catch {
    throw new Error('INVALID_BACKUP_JSON');
  }

  if (!identity || !options.review) throw new Error('IMPORT_REVIEW_REQUIRED');
  assertWriteIdentity(identity);
  const db = getDb();
  return reviewAndImport(db, data, options.review, () => {
    assertWriteIdentity(identity);
    if (getDb() !== db) throw new Error('IMPORT_WALLET_CHANGED');
  }, () => options.onPhase?.('restoring'));
}
