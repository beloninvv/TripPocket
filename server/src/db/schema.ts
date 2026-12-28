export const EXPECTED_MIGRATIONS = [
  '001_auth.sql',
  '002_security.sql',
  '003_business.sql',
  '004_runtime_grants.sql',
  '005_retention.sql',
  '006_sync.sql',
  '007_sync_protection.sql',
  '008_fund_entry_personal.sql',
  '009_transaction_payment_method.sql',
  '010_fund_archive.sql',
  '011_product_metrics.sql',
  '012_pilot_usage.sql',
  '013_registration.sql',
] as const;

// Never include these tables in the wallet sync projections.
export const METRICS_TABLES = [
  'product_metrics_consent',
  'product_metrics_days',
  'product_metrics_events',
  'account_metrics_exclusions',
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

export const AUTH_TABLES = ['user', 'session', 'account', 'verification', 'rateLimit',
  'blocked_emails', 'registration_policy', 'signup_notices'] as const;
