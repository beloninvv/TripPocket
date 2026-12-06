import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { getDb } from '../db';
import {
  importBackupV1,
  importBackupV2,
  parseBackup,
  type BackupV1,
  type BackupV2,
  type ImportResult,
  type ImportOptions,
} from './backupImport';
import { buildCsv, buildJson } from './backupData';
import { assertWriteIdentity, captureWriteIdentity } from './accountGuard';

/** Формат и импорт бэкапа живут отдельно от Expo-модулей (см. backupImport.ts). */
export type { BackupV1, BackupV2, ImportResult } from './backupImport';

async function writeAndShare(filename: string, content: string, mimeType: string) {
  const file = new File(Paths.cache, filename);
  if (file.exists) file.delete();
  file.create();
  file.write(content);

  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(file.uri, { mimeType, UTI: 'public.item' });
  }
}

export async function exportCsv(): Promise<void> {
  const content = await buildCsv();
  const stamp = new Date().toISOString().slice(0, 10);
  await writeAndShare(`trippocket-${stamp}.csv`, content, 'text/csv');
}

export async function exportJson(): Promise<void> {
  const content = await buildJson();
  const stamp = new Date().toISOString().slice(0, 10);
  await writeAndShare(`trippocket-backup-${stamp}.json`, content, 'application/json');
}

/**
 * Восстанавливает данные из JSON-бэкапа (v1 или v2).
 * Полностью заменяет текущие данные. Возвращает null при отмене выбора файла.
 */
export async function importJson(options: ImportOptions = {}): Promise<ImportResult | null> {
  const identity = captureWriteIdentity();
  options.onPhase?.('choosing');
  const picked = await DocumentPicker.getDocumentAsync({
    type: 'application/json',
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;

  options.onPhase?.('reading');
  const content = await new File(picked.assets[0].uri).text();
  const data = parseBackup(content);

  assertWriteIdentity(identity);
  options.onPhase?.('restoring');
  if ('transactions' in data && Array.isArray(data.transactions)) {
    return importBackupV2(getDb(), data as BackupV2);
  }
  return importBackupV1(getDb(), data as BackupV1);
}
