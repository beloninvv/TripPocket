// Embedded browsers may omit this API or throw a SecurityError on access.
// The wallet and sync can still work without an offline launch.
export function browserWorkers(): ServiceWorkerContainer | undefined {
  try {
    if (typeof window === 'undefined' || !window.isSecureContext) return;
    const workers = navigator.serviceWorker;
    return typeof workers?.register === 'function' ? workers : undefined;
  } catch {
    return;
  }
}
