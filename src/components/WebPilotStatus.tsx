import type { ReactNode } from 'react';

/** The native app does not load browser storage or service-worker code. */
export function WebPilotStatus({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export function useUpdateWorkers(): ServiceWorkerContainer | undefined {
  return undefined;
}

export function useUpdateHold(_blocked: boolean) {}

export function OfflineDetails() {
  return null;
}
