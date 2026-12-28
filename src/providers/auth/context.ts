import { createContext, useContext } from 'react';

import type { AccountIdentity } from '../../sync/identity';
import type {
  SyncConflictRecord,
  SyncConflictResolution,
  SyncStatus,
} from '../../sync/types';
import type { CachedAccount, SessionInfo } from './types';

export type AccountContextValue = {
  descriptor: CachedAccount;
  identity: AccountIdentity;
  status: SyncStatus | null;
  syncing: boolean;
  lastError: string | null;
  /** Runs one push+pull cycle and refreshes the displayed status. */
  syncNow(): Promise<SyncStatus | null>;
  refreshStatus(): Promise<SyncStatus | null>;
  /** Signs out server-side first; only then locks the wallet and navigates. */
  logout(): Promise<void>;
  getConflicts(openOnly?: boolean): Promise<SyncConflictRecord[]>;
  resolveConflict(conflict: SyncConflictRecord, resolution: SyncConflictResolution): Promise<void>;
  listSessions(): Promise<{ currentSessionId: string; sessions: SessionInfo[] }>;
  revokeSession(id: string): Promise<void>;
  revokeOtherSessions(): Promise<number>;
  /** Called by any UI flow that received a 401. */
  authRequired(): void;
};

const AccountContext = createContext<AccountContextValue | null>(null);

export const AccountProvider = AccountContext.Provider;

/** Null on native (local wallet) and before the web gate is ready. */
export function useAccount(): AccountContextValue | null {
  return useContext(AccountContext);
}
