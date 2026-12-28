import { getDb, isAccountMode } from '../db';
import type { SettingRow } from '../db/types';
import type { SettingKey } from '../sync/types';
import { writeSetting } from './entityMutations';

export type { SettingKey };

export async function getSetting(key: SettingKey): Promise<string | null> {
  const row = await getDb().getFirstAsync<SettingRow>(
    'SELECT key, value FROM settings WHERE key = ?',
    [key]
  );
  return row?.value ?? null;
}

export async function setSetting(key: SettingKey, value: string): Promise<void> {
  await writeSetting(getDb(), key, value, isAccountMode());
}

export async function getAllSettings(): Promise<Record<string, string>> {
  const rows = await getDb().getAllAsync<SettingRow>('SELECT key, value FROM settings');
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
