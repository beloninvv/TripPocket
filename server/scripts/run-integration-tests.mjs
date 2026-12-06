import { readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { config as loadDotenv } from 'dotenv';

// Integration tests migrate and TRUNCATE their target. They only ever run
// against a database explicitly named trippocket_test[_suffix]; the test file
// enforces that again before opening a connection.
loadDotenv({ path: process.env.ENV_FILE ?? '.env', quiet: true });

function toTestUrl(value) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    url.pathname = '/trippocket_test';
    return url.toString();
  } catch {
    return undefined;
  }
}

const runtimeUrl =
  (process.env.TEST_DATABASE_URL ?? '').trim() || toTestUrl(process.env.DATABASE_URL);
const migrationUrl =
  (process.env.TEST_MIGRATION_DATABASE_URL ?? '').trim() ||
  toTestUrl(process.env.MIGRATION_DATABASE_URL ?? process.env.ADMIN_DATABASE_URL);

if (!runtimeUrl || !migrationUrl) {
  console.error(
    'Set TEST_DATABASE_URL and TEST_MIGRATION_DATABASE_URL, or provide ' +
      'DATABASE_URL and MIGRATION_DATABASE_URL in .env so the trippocket_test ' +
      'URLs can be derived.'
  );
  process.exit(2);
}

if (runtimeUrl === process.env.DATABASE_URL || migrationUrl === process.env.MIGRATION_DATABASE_URL) {
  // A test database name is still required by the in-test guard, but this
  // catches the most common accidental override early.
  console.error(
    'Refusing to run integration tests with non-test database URLs. ' +
      'Use TEST_DATABASE_URL/TEST_MIGRATION_DATABASE_URL pointing at trippocket_test.'
  );
  process.exit(2);
}

const testFiles = readdirSync('tests/integration')
  .filter((name) => name.endsWith('.test.ts'))
  .sort()
  .map((name) => `tests/integration/${name}`);

const env = {
  ...process.env,
  TEST_DATABASE_URL: runtimeUrl,
  TEST_MIGRATION_DATABASE_URL: migrationUrl,
};

// Run files one at a time. Both suites migrate/TRUNCATE the same disposable
// database, so the Node test runner's default cross-file parallelism would
// race. Serializing the files is the smallest safe runner change.
for (const file of testFiles) {
  const code = await new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['node_modules/tsx/dist/cli.mjs', '--test', file],
      { stdio: 'inherit', env }
    );
    child.on('error', () => resolve(1));
    child.on('exit', (exitCode, signal) => {
      if (signal) {
        process.kill(process.pid, signal);
        resolve(1);
        return;
      }
      resolve(exitCode ?? 1);
    });
  });

  if (code !== 0) process.exit(code);
}

process.exit(0);
