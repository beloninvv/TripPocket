import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { cp, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvedWebFile, collectWebFiles } from '../../scripts/web-artifacts.mjs';

test('approved web resources include login and exclude personal and generated material', async () => {
  const sources = await collectWebFiles('public');
  assert.ok(sources.includes('login/login.js'));
  for (const file of ['unlisted.json', 'wallet.csv', '2026-01.db', 'a.key', 'sub/.env', 'owner.sqlite',
    'trippocket-import.json', 'trippocket-backup-2026-12-25 2.json', 'trippocket-metrics.html',
    '_expo/private.json', 'assets/../login/login.js', 'assets/wallet.json', 'assets/test.pem',
    'assets/.local/private.png', 'assets/report.html', 'service-worker.js', 'account.txt']) {
    assert.equal(approvedWebFile(file, false), false);
    assert.equal(approvedWebFile(file, true), false);
  }
  for (const file of ['_expo/.routes.json', 'favicon.ico', 'assets/pack/logo.png',
    '_expo/static/js/web/[id]-x.js', 'assets/worker.wasm', 'assets/a.ttf']) {
    assert.equal(approvedWebFile(file, false), false);
    assert.equal(approvedWebFile(file, true), true);
  }
});

test('rejects a symbolic link even with an approved name and an unlisted financial file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'trippocket-assets-'));
  try {
    await cp('public', root, { recursive: true });
    const extra = join(root, 'export.json');
    await writeFile(extra, '{}');
    await assert.rejects(collectWebFiles(root), /Unreviewed/);
    await rm(extra);
    const icon = join(root, 'icon-512.png');
    await rm(icon);
    await symlink('icon-192.png', icon);
    await assert.rejects(collectWebFiles(root), /Unreviewed/);
  } finally { await rm(root, { force: true, recursive: true }); }
});
