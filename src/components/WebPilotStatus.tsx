import type { ReactNode } from 'react';
import type { ProfileUpdate } from '../lib/pwaUpdates';

/** The native app does not load browser storage or service-worker code. */
export function WebPilotStatus({ children }: { children: ReactNode; locked: boolean }) {
  return <>{children}</>;
}

export function usePilotUpdate(): ProfileUpdate | undefined {
  return undefined;
}

export function checkWebUpdate() {}

export function useUpdateHold(_blocked: boolean) {}

export function OfflineDetails() {
  return null;
}
