/**
 * Integration tests migrate and TRUNCATE the target database. This guard runs
 * before any connection is opened and fails closed unless both URLs point at
 * the same, explicitly disposable test database.
 */

export class UnsafeTestDatabaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeTestDatabaseError';
  }
}

const TEST_DATABASE_NAME = /^trippocket_test(?:_[a-z0-9]+)*$/;

type ParsedTarget = {
  hostname: string;
  port: string;
  database: string;
};

function parseTarget(variable: string, raw: string | undefined): ParsedTarget {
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

  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!TEST_DATABASE_NAME.test(database)) {
    throw new UnsafeTestDatabaseError(
      `${variable} must target an explicitly disposable test database named ` +
        `trippocket_test or trippocket_test_*; refusing to touch "${database || '(none)'}"`
    );
  }

  return {
    hostname: url.hostname.toLowerCase(),
    port: url.port || '5432',
    database,
  };
}

export type DisposableTestTargets = {
  runtimeUrl: string;
  migrationUrl: string;
  database: string;
};

export function assertDisposableTestDatabase(
  runtimeUrl: string | undefined,
  migrationUrl: string | undefined
): DisposableTestTargets {
  const runtime = parseTarget('TEST_DATABASE_URL', runtimeUrl);
  const migration = parseTarget('TEST_MIGRATION_DATABASE_URL', migrationUrl);

  if (
    runtime.hostname !== migration.hostname ||
    runtime.port !== migration.port ||
    runtime.database !== migration.database
  ) {
    throw new UnsafeTestDatabaseError(
      'TEST_DATABASE_URL and TEST_MIGRATION_DATABASE_URL must target the same test database'
    );
  }

  return {
    runtimeUrl: runtimeUrl as string,
    migrationUrl: migrationUrl as string,
    database: runtime.database,
  };
}
