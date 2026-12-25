export const EXPECTED_MIGRATIONS = [
  '001_auth.sql',
  '002_security.sql',
  '003_business.sql',
  '004_runtime_grants.sql',
  '005_retention.sql',
  '006_sync.sql',
  '007_sync_protection.sql',
  '008_fund_entry_personal.sql',
] as const;

export const BUSINESS_TABLES = [
  'spheres',
  'categories',
  'trips',
  'transactions',
  'templates',
  'rates',
  'funds',
  'fund_entries',
  'settings',
] as const;

/**
 * Protocol metadata tables. They are not business rows, but they are
 * tenant-scoped and must be checked for FORCE RLS in the same way.
 */
export const SYNC_TABLES = [
  'sync_state',
  'sync_records',
  'sync_journal',
  'sync_operations',
  'sync_owner_keys',
  'sync_edges',
] as const;

export const AUTH_TABLES = ['user', 'session', 'account', 'verification', 'rateLimit'] as const;
