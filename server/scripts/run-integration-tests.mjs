import { readdirSync } from 'node:fs';
import { finished } from 'node:stream/promises';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { config as loadDotenv } from 'dotenv';
import { tsImport } from 'tsx/esm/api';

// Integration tests migrate and TRUNCATE their target. They only ever run
// against trippocket_test. Check before launch and again in each test file.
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

const { assertDisposableTestDatabase, UnsafeTestDatabaseError } =
  await tsImport('../tests/helpers/test-database.ts', import.meta.url);
try {
  const targets = assertDisposableTestDatabase(runtimeUrl, migrationUrl);
  process.env.TEST_DATABASE_URL = targets.runtimeUrl;
  process.env.TEST_MIGRATION_DATABASE_URL = targets.migrationUrl;
} catch (error) {
  if (!(error instanceof UnsafeTestDatabaseError)) throw error;
  console.error(error.message);
  process.exit(2);
}

const testFiles = readdirSync('tests/integration')
  .filter((name) => name.endsWith('.test.ts'))
  .sort()
  .map((name) => `tests/integration/${name}`);
if (!testFiles.length) throw new Error('No integration tests found');

// Each file migrates and truncates the same database. Finish one before starting the next.
for (const file of testFiles) {
  const runner = run({ files: [file], execArgv: ['--import', import.meta.resolve('tsx')] });
  let complete = false;
  let successful = false;
  let ignoredSuite = false;
  // Node does not include skipped suites in its skipped test count.
  runner.on('test:complete', ({ details, skip, todo }) => {
    if (details?.type === 'suite' && (skip !== undefined || todo !== undefined)) ignoredSuite = true;
  });
  runner.on('test:summary', ({ file: source, counts, success }) => {
    // An empty file can pass as a single test in the aggregate summary.
    if (source) complete = success && counts.passed > 0 && counts.passed === counts.tests;
    else successful = success;
  });
  const report = runner.compose(spec);
  report.pipe(process.stdout, { end: false });
  await finished(report, { cleanup: true });
  if (!complete || !successful || ignoredSuite) {
    console.error(`Incomplete integration run in ${file}. Every file must run tests without failures, skips or todos.`);
    process.exitCode = 1;
    break;
  }
}
