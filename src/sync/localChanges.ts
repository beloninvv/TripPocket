import { unwrapDatabase, type SyncDatabase } from './db';

const listeners = new WeakMap<SyncDatabase, Set<() => void>>();

/** Local repository commits only; remote apply and imports never publish. */
export function notifyLocalChange(db: SyncDatabase): void {
  for (const listener of listeners.get(unwrapDatabase(db)) ?? []) {
    try {
      listener();
    } catch {
      // Scheduling sync must never turn a committed save into a failed save.
    }
  }
}

/** Bind to the connection, including its read-gated repository wrappers. */
export function subscribeLocalChanges(db: SyncDatabase, listener: () => void): () => void {
  const raw = unwrapDatabase(db);
  let bound = listeners.get(raw);
  if (!bound) listeners.set(raw, bound = new Set());
  bound.add(listener);
  return () => {
    bound.delete(listener);
    if (!bound.size && listeners.get(raw) === bound) listeners.delete(raw);
  };
}
