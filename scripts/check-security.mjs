/** Repeatable control checks with synthetic data. No production config, requests
 * to a public service or destructive PostgreSQL setup is required here. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
if (existsSync(join(root, '.git'))) {
  const privacy = spawnSync(process.execPath, ['scripts/check-wallet-exports.mjs'], { cwd: root, stdio: 'inherit' });
  if (privacy.status !== 0) throw new Error('Review the Git index before publishing.');
} else console.log('Source tree has no Git index. Skipping the local index check.');
const groups = [
  ['server', 'Sign-in, request limits, origin, sessions, privacy and protected storage', [
    'abuse-guard', 'auth-config', 'csrf', 'email', 'env', 'ip', 'metrics', 'metrics-report',
    'otp-admission', 'otp-timing', 'protection', 'signup-mail', 'session-owner-guard', 'sign-out',
    'sync-guard', 'test-database-guard', 'turnstile',
  ].map(name => 'tests/unit/' + name + '.test.ts')],
  ['.', 'Offline accounts, identity, PIN and private pilot data', [
    'account', 'accountGuard', 'auth-api', 'device-pin', 'device-key', 'productActivity',
  ].map(name => 'tests/client-sync/' + name + '.test.ts')],
  ['.', 'LAN test scope and release privacy', [
    'tests/manual/phone-security.test.ts', 'tests/release/web-artifacts.test.mjs',
    'tests/release/wallet-exports.test.mjs',
  ]],
];

let total = 0;
for (const [directory, name, files] of groups) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-reporter=tap', ...files], {
    cwd: join(root, directory), encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'test', ENV_FILE: '/dev/null' },
  });
  const stat = key => Number(new RegExp('^# ' + key + ' (\\d+)$', 'm').exec(result.stdout)?.[1]);
  if (result.status !== 0 || !stat('tests') || stat('tests') !== stat('pass') ||
      stat('fail') !== 0 || stat('skipped') !== 0 || stat('cancelled') !== 0 || stat('todo') !== 0) {
    process.stderr.write(result.stdout + result.stderr);
    throw new Error('Incomplete security test group: ' + name);
  }
  console.log(name + ' — ' + stat('pass') + ' passed');
  total += stat('pass');
}
if (total < 50) throw new Error('Expected at least 50 defensive regression checks');
console.log('Total defensive checks passed: ' + total);
