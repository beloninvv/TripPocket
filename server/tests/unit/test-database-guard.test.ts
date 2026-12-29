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
    assert.deepEqual(targets, { runtimeUrl: runtime, migrationUrl: migration, database: 'trippocket_test' });
  });

  for (const suffix of ['_phone', '_passkey', '_ci', '_other', '%5Fphone']) {
    it(`refuses trippocket_test${suffix} even when both roles agree`, () => {
      const replace = (url: string) => url.replace('trippocket_test', 'trippocket_test' + suffix);
      expectUnsafe(replace(runtime), replace(migration));
      expectUnsafe(replace(runtime), migration);
      expectUnsafe(runtime, replace(migration));
    });
  }

  it('rejects connection parameter overrides on either URL', () => {
    for (const override of [
      'host=other', 'port=55434', '%68ost=other', 'database=trippocket_test_phone',
      'dbname=trippocket_test_passkey', 'options=secret', 'connectionString=secret',
    ]) {
      const message = expectUnsafe(runtime + '&' + override, migration);
      assert.doesNotMatch(message, /secret/);
      expectUnsafe(runtime, migration + '&' + override);
    }
  });

  it('pins an omitted port to 5432 for both roles even if PGPORT is set', () => {
    const targets = assertDisposableTestDatabase(
      runtime.replace(':55433', ''),
      migration.replace(':55433', ':5432').replace('postgres:', 'postgresql:')
    );
    assert.equal(new URL(targets.runtimeUrl).port, '5432');
    assert.equal(new URL(targets.migrationUrl).port, '5432');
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
    expectUnsafe(runtime, migration.replace('127.0.0.1', 'localhost'));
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
    for (const url of [
      'postgres:///trippocket_test',
      'postgres://%2Ftmp/trippocket_test',
      'postgres://localhost:0/trippocket_test',
      'postgres://localhost/trippocket_test%ZZ',
      'postgres://localhost/trippocket_test/',
      'postgres://localhost/trippocket_test#other',
    ]) {
      expectUnsafe(url, url);
    }
    expectUnsafe(
      'mysql://app:secret@127.0.0.1/trippocket_test',
      'mysql://app:secret@127.0.0.1/trippocket_test'
    );
  });
});
