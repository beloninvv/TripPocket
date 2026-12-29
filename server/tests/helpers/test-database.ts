/**
 * Integration tests migrate and TRUNCATE their target. Manual phone databases
 * persist between runs and must never be treated as disposable fixtures.
 */

export class UnsafeTestDatabaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeTestDatabaseError';
  }
}

const DISPOSABLE_DATABASE = 'trippocket_test';
export const PHONE_DATABASE = 'trippocket_test_phone';
export const PASSKEY_DATABASE = 'trippocket_test_passkey';
type TestDatabase = typeof DISPOSABLE_DATABASE | typeof PHONE_DATABASE | typeof PASSKEY_DATABASE;

export function phoneDatabaseName(bonjour: boolean) {
  return bonjour ? PASSKEY_DATABASE : PHONE_DATABASE;
}

function parseTarget(variable: string, raw: string | undefined, database: TestDatabase): URL {
  if (!raw || raw.trim() === '') {
    throw new UnsafeTestDatabaseError(`${variable} is required`);
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeTestDatabaseError(`${variable} is not a valid PostgreSQL URL`);
  }

  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new UnsafeTestDatabaseError(`${variable} must use the postgres protocol`);
  }

  if (url.pathname !== '/' + database) {
    throw new UnsafeTestDatabaseError(`${variable} must target ${database}`);
  }
  // pg decodes socket hosts and can override connection fields from the query.
  if (!url.hostname || url.hostname.includes('%') || url.port === '0') {
    throw new UnsafeTestDatabaseError(`${variable} must specify a PostgreSQL host and valid port`);
  }
  if (database !== DISPOSABLE_DATABASE && !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new UnsafeTestDatabaseError('Phone tests require a loopback PostgreSQL URL');
  }
  if (url.hash || [...url.searchParams.keys()].some((key) => key !== 'sslmode')) {
    throw new UnsafeTestDatabaseError(`${variable} only allows the sslmode query parameter`);
  }

  // Return the checked port explicitly so pg cannot substitute PGPORT.
  if (!url.port) url.port = '5432';
  return url;
}

function assertTargets<Database extends TestDatabase>(
  runtimeUrl: string | undefined,
  migrationUrl: string | undefined,
  database: Database
) {
  const runtime = parseTarget('TEST_DATABASE_URL', runtimeUrl, database);
  const migration = parseTarget('TEST_MIGRATION_DATABASE_URL', migrationUrl, database);

  if (runtime.host.toLowerCase() !== migration.host.toLowerCase()) {
    throw new UnsafeTestDatabaseError(
      'TEST_DATABASE_URL and TEST_MIGRATION_DATABASE_URL must target the same test database'
    );
  }

  return { runtimeUrl: runtime.href, migrationUrl: migration.href, database };
}

export type DisposableTestTargets = ReturnType<typeof assertDisposableTestDatabase>;

export function assertDisposableTestDatabase(
  runtimeUrl: string | undefined,
  migrationUrl: string | undefined
) {
  return assertTargets(runtimeUrl, migrationUrl, DISPOSABLE_DATABASE);
}

export function assertPhoneTestDatabase(
  runtimeUrl: string | undefined,
  migrationUrl: string | undefined,
  bonjour: boolean
) {
  return assertTargets(runtimeUrl, migrationUrl, phoneDatabaseName(bonjour));
}
