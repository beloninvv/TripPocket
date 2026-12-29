#!/usr/bin/env bash
# Keep the worker on its dedicated Docker bridge so browsers can return online.
set -euo pipefail
cd "$(dirname "$0")/../.."

node_version=$(node --version)
expected_node="v$(<.nvmrc)"
if [[ $node_version != "$expected_node" ]]; then
  echo "Expected Node $expected_node from .nvmrc, found $node_version." >&2
  exit 1
fi

prepare() {
  node scripts/check-wallet-exports.mjs
  node scripts/check-wallet-exports.mjs --history
  if [[ ! ${BASE_SHA:-} =~ ^[0-9a-f]{40}$ ]]; then
    echo 'Expected a full BASE_SHA for the commit range.' >&2
    exit 1
  fi
  git cat-file -e "$BASE_SHA^{commit}"
  gitleaks git --redact=100 --log-opts="$BASE_SHA..HEAD" .
  gitleaks git --redact=100 --pre-commit --staged .

  npm ci
  npm --prefix server ci
  npm audit --audit-level=high
  npm --prefix server audit --audit-level=high
  npm audit signatures
  npm --prefix server audit signatures
}

verify() {
  # Use the same binaries as the PWA tests, including full Chromium in headless mode.
  node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';
import playwright from 'playwright-core/package.json' with { type: 'json' };
import registry from './node_modules/playwright-core/browsers.json' with { type: 'json' };
import manifest from './package.json' with { type: 'json' };
import lock from './package-lock.json' with { type: 'json' };

const { driverVersion } = JSON.parse(readFileSync('/ms-playwright/.docker-info', 'utf8'));
assert.equal(manifest.devDependencies['playwright-core'], driverVersion);
assert.equal(lock.packages[''].devDependencies['playwright-core'], driverVersion);
assert.equal(lock.packages['node_modules/playwright-core'].version, driverVersion);
assert.equal(playwright.version, driverVersion);

for (const type of [chromium, webkit]) {
  const name = type.name();
  const entry = registry.browsers.find(item => item.name === name);
  assert.ok(entry?.browserVersion && /^\d+$/.test(entry.revision), 'Missing browser metadata for ' + name);
  const executablePath = type.executablePath();
  assert.ok(executablePath.startsWith(`/ms-playwright/${name}-${entry.revision}/`), 'Unexpected path: ' + executablePath);
  const browser = await type.launch({ executablePath, headless: true });
  try {
    assert.equal(browser.version(), entry.browserVersion, 'Unexpected ' + name + ' version');
    console.log(`Playwright ${driverVersion}: ${name} ${browser.version()} (revision ${entry.revision})`);
    const page = await browser.newPage();
    const context = page.context();
    const online = () => page.evaluate(() => navigator.onLine);
    assert.equal(await online(), true, `${name}: navigator.onLine started false. Check the worker's Docker bridge.`);
    await context.setOffline(true);
    assert.equal(await online(), false, `${name}: navigator.onLine stayed true after setOffline(true).`);
    await context.setOffline(false);
    assert.equal(await online(), true, `${name}: navigator.onLine stayed false after setOffline(false). Check the worker's Docker bridge.`);
  } finally {
    await browser.close();
  }
}
NODE

  npm run lint
  npm run typecheck
  npm run typecheck:phone
  npm --prefix server run typecheck

  npm run test:sync
  npm run test:converter
  npm --prefix server test
  npm run test:security
  node --test tests/release/*.test.mjs

  npm --prefix server run build
  npm run build:web:pilot
  gitleaks dir --redact=100 server/dist
  gitleaks dir --redact=100 dist-web-pilot
}

case "${1:-}" in
  prepare) prepare ;;
  verify) verify ;;
  *) echo 'Usage: bash scripts/ci/checks.sh prepare|verify' >&2; exit 2 ;;
esac
