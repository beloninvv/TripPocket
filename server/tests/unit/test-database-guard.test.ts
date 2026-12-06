import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertDisposableTestDatabase,
  UnsafeTestDatabaseError,
} from '../helpers/test-database.js';

const runtime =
  'postgres://trippocket_app:runtime-secret@127.0.0.1:55433/trippocket_test?sslmode=disable';
const migration =
  'postgres://trippocket_migrator:migration-secret@127.0.0.1:55433/trippocket_test?sslmode=disable';

function expectUnsafe(runtimeUrl: string | undefined, migrationUrl: string | undefined): string {
  let message = '';
  assert.throws(
    () => assertDisposableTestDatabase(runtimeUrl, migrationUrl),
    (error: unknown) => {
      assert.ok(error instanceof UnsafeTestDatabaseError);
      message = error.message;
      return true;
    }
  );
  return message;
}

describe('integration database safety guard', () => {
  it('accepts an explicitly named test database', () => {
    const targets = assertDisposableTestDatabase(runtime, migration);
    assert.equal(targets.database, 'trippocket_test');
  });

  it('accepts suffixed test databases', () => {
    const targets = assertDisposableTestDatabase(
      runtime.replace('/trippocket_test?', '/trippocket_test_ci?'),
      migration.replace('/trippocket_test?', '/trippocket_test_ci?')
    );
    assert.equal(targets.database, 'trippocket_test_ci');
  });

  it('refuses the development database even when the host is local', () => {
    const message = expectUnsafe(
      runtime.replace('/trippocket_test?', '/trippocket?'),
      migration.replace('/trippocket_test?', '/trippocket?')
    );
    assert.match(message, /trippocket_test/);
    assert.ok(!message.includes('runtime-secret'), 'passwords must not leak');
  });

  it('refuses mismatched targets', () => {
    expectUnsafe(
      runtime,
      migration.replace('127.0.0.1:55433', '127.0.0.1:55432')
    );
    expectUnsafe(
      runtime,
      migration.replace('/trippocket_test?', '/trippocket_test_other?')
    );
  });

  it('refuses missing or malformed connection strings', () => {
    expectUnsafe(undefined, migration);
    expectUnsafe(runtime, undefined);
    expectUnsafe('not-a-url', 'not-a-url');
    expectUnsafe(
      'mysql://app:secret@127.0.0.1/trippocket_test',
      'mysql://app:secret@127.0.0.1/trippocket_test'
    );
  });
});
