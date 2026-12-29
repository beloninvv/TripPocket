import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/run-sync-e2e.mjs', import.meta.url));

// Keep the runner fixtures independent of PostgreSQL and the developer's environment.
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'tp-sync-runner-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const dir = join(cwd, 'tests/client-sync/e2e');
  mkdirSync(dir, { recursive: true });
  const write = (name, body) => writeFileSync(join(dir, name + '.test.ts'), body);
  const run = (runtime = 'runtime', migration = 'migration') =>
    spawnSync(process.execPath, [script], { cwd, encoding: 'utf8',
      env: { PATH: process.env.PATH, TEST_DATABASE_URL: runtime, TEST_MIGRATION_DATABASE_URL: migration } });
  return { write, run };
}

test('requires both explicit test URLs before starting any suite', t => {
  const { write, run } = fixture(t);
  write('one', "require('node:test')('ran fixture', () => {});");
  for (const result of [run('', ''), run(' ', 'migration'), run('runtime', '')]) {
    assert.equal(result.status, 2);
    assert.match(result.stderr, /TEST_DATABASE_URL/);
    assert.doesNotMatch(result.stdout, /ran fixture/);
  }
});

test('rejects missing, empty, skipped and failing files even beside a passing suite', t => {
  const { write, run } = fixture(t);
  assert.notEqual(run().status, 0);
  write('one', "require('node:test')('first', () => {});");
  assert.equal(run().status, 0);
  for (const body of [
    '',
    "require('node:test').describe.skip('nothing', () => {});",
    "require('node:test').skip('ignored', () => {});",
    "require('node:test').todo('not implemented');",
    "require('node:test')('failure', () => { throw Error('failed'); });",
  ]) {
    write('two', body);
    assert.notEqual(run().status, 0, body);
  }
  write('two', "require('node:test')('second', () => {});");
  assert.equal(run().status, 0);
});

test('rejects a skipped or deferred suite beside passing tests in the same file', t => {
  const { write, run } = fixture(t);
  for (const directive of ['skip', 'todo']) {
    write('mixed', `
      const { test, describe } = require('node:test');
      test('ran fixture', () => {});
      describe.${directive}('sync', () => { test('offline write', () => {}); });
    `);
    const result = run();
    assert.match(result.stdout, /ran fixture/);
    assert.equal(result.status, 1, directive);
  }
});
