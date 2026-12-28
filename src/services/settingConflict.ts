import type { TFunction } from 'i18next';
import { isSyncedSetting, type SyncedSettingKey, type SyncConflictRecord } from '../sync/types';
import { validateEntityData } from '../sync/validate';

const TITLES: Record<SyncedSettingKey, string> = {
  base_currency: 'settings.baseCurrency',
  last_currency: 'conflicts.lastCurrency',
  last_sphere: 'conflicts.lastSphere',
  last_in_trip: 'conflicts.lastInTrip',
  active_trip_id: 'conflicts.activeTrip',
};

type LookupName = (
  key: 'active_trip_id' | 'last_sphere',
  id: string
) => Promise<string | null>;

export type ConflictPreview = {
  title: string;
  local: string;
  server: string;
};

/** A missing row, a deleted row and an intentionally cleared selection are distinct. */
export async function describeSettingConflict(
  conflict: SyncConflictRecord,
  t: TFunction,
  lookup: LookupName
): Promise<ConflictPreview> {
  const { entity, key, localData, remoteData, remoteVersion, remoteDeleted } = conflict;
  if (entity !== 'settings' || !isSyncedSetting(key) || !remoteVersion || remoteDeleted === null) {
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
  async function label(value: string) {
    if (value === '') return t('conflicts.cleared');
    switch (key) {
      case 'last_in_trip':
        return value === '1' ? t('conflicts.inTrip') : value === '0' ? t('conflicts.outsideTrip') : value;
      case 'last_sphere':
      case 'active_trip_id':
        return (await lookup(key, value))?.trim() || t('conflicts.missingItem', { id: value });
      default:
        return value;
    }
  }
  let local = typeof localValue === 'string' ? await label(localValue) : t('conflicts.notSet');
  let server = typeof serverValue === 'string' ? await label(serverValue)
    : missing ? t('conflicts.missingServer') : t('conflicts.deleted');
  // Different spheres or trips may share a name.
  if (localValue !== serverValue && local === server) {
    if (localValue) local += ` · ${localValue}`;
    if (serverValue) server += ` · ${serverValue}`;
  }
  return { title: t(TITLES[key]), local, server };
}
