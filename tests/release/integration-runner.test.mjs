import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('../../server/', import.meta.url));
const script = join(server, 'scripts/run-integration-tests.mjs');
const runtime = 'postgres://app@127.0.0.1:1/trippocket_test';
const migration = 'postgres://migrator@127.0.0.1:1/trippocket_test';
const pass = "import { test } from 'node:test'; test('ran fixture', () => {});";

// Each fixture uses an isolated working directory, no .env and no database connection.
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'tp-integration-runner-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const dir = join(cwd, 'tests/integration');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cwd, 'package.json'), '{"type":"module"}');
  symlinkSync(join(server, 'node_modules'), join(cwd, 'node_modules'), 'junction');
  const write = (name, body) => writeFileSync(join(dir, name + '.test.ts'), body);
  const run = (overrides = {}) => {
    const result = spawnSync(process.execPath, [script], { cwd, encoding: 'utf8', timeout: 15000,
      env: { PATH: process.env.PATH, TEST_DATABASE_URL: runtime, TEST_MIGRATION_DATABASE_URL: migration,
        ...overrides } });
    if (result.error) throw result.error;
    return result;
  };
  return { write, run };
}

test('requires a nonempty integration directory', t => {
  const { run } = fixture(t);
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No integration tests found/);
});

test('rejects a run containing only a skipped integration suite', t => {
  const { write, run } = fixture(t);
  write('one', "import { describe } from 'node:test'; describe.skip('all', () => {});");
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Incomplete integration run.*one\.test\.ts/);
});

for (const [label, body] of Object.entries({
  'an empty file': '',
  'an empty suite': "import { describe } from 'node:test'; describe('empty', () => {});",
  'an early exit without a summary': 'process.exit(0);',
  'a skipped test': pass + "test.skip('skipped', () => {});",
  'a todo test': pass + "test.todo('later');",
  'a skipped suite alongside a pass': pass + "import { describe } from 'node:test'; describe.skip('all', () => {});",
  'a deferred suite alongside a pass': pass + "import { describe } from 'node:test'; describe.todo('later', () => {});",
  'a failure': pass + "test('fails', () => { throw Error('failed'); });",
})) {
  test(`rejects ${label} even when the previous integration file passed`, t => {
    const { write, run } = fixture(t);
    write('a', pass);
    write('b', body);
    write('c', "import { test } from 'node:test'; test('should not run', () => {});");
    const result = run();
    assert.match(result.stdout, /ran fixture/);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /Incomplete integration run.*b\.test\.ts/);
    assert.doesNotMatch(result.stdout, /should not run/);
  });
}

test('executes TypeScript files in order with the two derived test targets', t => {
  const { write, run } = fixture(t);
  write('b', `
    import { test } from 'node:test';
    import { readFileSync } from 'node:fs';
    import assert from 'node:assert/strict';
    test('second', () => assert.equal(readFileSync('marker', 'utf8'), 'done'));
  `);
  write('a', `
    import { test } from 'node:test';
    import { writeFileSync } from 'node:fs';
    import assert from 'node:assert/strict';
    import { setTimeout } from 'node:timers/promises';
    test('first', async () => {
      const marker: string = 'done';
      assert.equal(process.env.TEST_DATABASE_URL, '${runtime}');
      assert.equal(process.env.TEST_MIGRATION_DATABASE_URL, '${migration}');
      await setTimeout(100);
      writeFileSync('marker', marker);
    });
  `);
  const result = run({ TEST_DATABASE_URL: '', TEST_MIGRATION_DATABASE_URL: '',
    DATABASE_URL: runtime.replace('trippocket_test', 'dev'),
    MIGRATION_DATABASE_URL: migration.replace('trippocket_test', 'dev') });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /first[\s\S]*second/);
});

test('rejects missing or unsafe targets before any integration file runs', t => {
  const { write, run } = fixture(t);
  write('one', pass);
  for (const overrides of [
    { TEST_DATABASE_URL: '' }, { TEST_MIGRATION_DATABASE_URL: '' },
    { DATABASE_URL: runtime }, { MIGRATION_DATABASE_URL: migration },
    { TEST_DATABASE_URL: runtime + '_phone' }, { TEST_MIGRATION_DATABASE_URL: migration + '_passkey' },
    { TEST_DATABASE_URL: runtime.replace(':1/', ':2/') },
  ]) {
    const result = run(overrides);
    assert.equal(result.status, 2);
    assert.doesNotMatch(result.stdout, /ran fixture/);
    assert.doesNotMatch(result.stderr, /postgres:\/\//);
  }
});
