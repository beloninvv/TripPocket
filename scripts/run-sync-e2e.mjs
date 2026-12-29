import { globSync } from 'node:fs';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';

if (!process.env.TEST_DATABASE_URL?.trim() || !process.env.TEST_MIGRATION_DATABASE_URL?.trim()) {
  console.error('Set TEST_DATABASE_URL and TEST_MIGRATION_DATABASE_URL for the disposable trippocket_test database.');
  process.exit(2);
}

const files = globSync('tests/client-sync/e2e/*.test.ts').sort();
if (!files.length) throw new Error('No client/server sync tests found');

// Node can report a passing file even if it registered no tests. Require a
// complete per-file summary as well as a successful aggregate result.
process.exitCode = 1;
const runner = run({ files, concurrency: 1 });
let complete = 0;
let ignoredSuites = 0;
// Node excludes whole skipped suites from counts.tests and counts.skipped.
runner.on('test:complete', ({ details, skip, todo }) => {
  if (details?.type === 'suite' && (skip || todo)) ignoredSuites++;
});
runner.on('test:summary', ({ file, counts, success }) => {
  if (file) {
    if (success && counts.passed > 0 && counts.passed === counts.tests) complete++;
  } else if (success && complete === files.length && ignoredSuites === 0) {
    process.exitCode = 0;
  } else {
    console.error(`Incomplete sync E2E run: ${complete}/${files.length} files passed, ${ignoredSuites} suites skipped or deferred.`);
  }
});
runner.compose(spec).pipe(process.stdout);
