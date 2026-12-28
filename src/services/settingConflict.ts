import type { TFunction } from 'i18next';
import type { SettingKey, SyncConflictRecord } from '../sync/types';
import { isSettingKey, validateEntityData } from '../sync/validate';

const TITLES: Record<SettingKey, string> = {
  language: 'settings.language',
  theme: 'settings.theme',
  base_currency: 'settings.baseCurrency',
  last_currency: 'conflicts.lastCurrency',
  last_category: 'conflicts.lastCategory',
  last_sphere: 'conflicts.lastSphere',
  last_in_trip: 'conflicts.lastInTrip',
  active_trip_id: 'conflicts.activeTrip',
};

type LookupName = (
  key: 'active_trip_id' | 'last_sphere' | 'last_category',
  id: string
) => Promise<string | null>;

export type ConflictPreview = {
  title: string;
  local: string;
  server: string;
  identical: boolean;
};

/** A missing row, a deleted row and an intentionally cleared selection are distinct. */
export async function describeSettingConflict(
  conflict: SyncConflictRecord,
  t: TFunction,
  lookup: LookupName
): Promise<ConflictPreview> {
  const { entity, key, localData, remoteData, remoteVersion, remoteDeleted } = conflict;
  if (entity !== 'settings' || !isSettingKey(key) || !remoteVersion || remoteDeleted === null) {
    throw new Error('Incomplete setting conflict');
  }
  const missing = remoteVersion === '0';
  if (missing || remoteDeleted) {
    if (remoteData !== null) throw new Error('Unexpected deleted setting value');
  } else {
    if (!remoteData) throw new Error('Missing remote setting value');
    validateEntityData(entity, key, remoteData);
  }
  const localValue = localData?.value;
  const serverValue = remoteData?.value;
  const identical = typeof localValue === 'string' && localValue === serverValue;
  async function label(value: string) {
    if (value === '') return t('conflicts.cleared');
    switch (key) {
      case 'theme':
        return ['system', 'dark', 'light'].includes(value) ? t(`settings.theme_${value}`) : value;
      case 'language':
        return value === 'ru' ? 'Русский' : value === 'en' ? 'English' : value;
      case 'last_in_trip':
        return value === '1' ? t('conflicts.inTrip') : value === '0' ? t('conflicts.outsideTrip') : value;
      case 'last_category':
      case 'last_sphere':
      case 'active_trip_id':
        return (await lookup(key, value))?.trim() || t('conflicts.missingItem', { id: value });
      default:
        return value;
    }
  }
  let local = typeof localValue === 'string' ? await label(localValue) : t('conflicts.notSet');
  let server = identical ? local : typeof serverValue === 'string' ? await label(serverValue)
    : missing ? t('conflicts.missingServer') : t('conflicts.deleted');
  // Two custom categories with the same name can be different records.
  if (!identical && local === server) {
    if (localValue) local += ` · ${localValue}`;
    if (serverValue) server += ` · ${serverValue}`;
  }
  return { title: t(TITLES[key]), local, server, identical };
}
