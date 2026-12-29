import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/check-wallet-exports.mjs', import.meta.url));

async function repo(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'tp-index-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  // Do not inherit a developer's real index, work tree or init templates.
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
  git('init', '-q', '--template=');
  const put = async (name, body) => writeFile(join(cwd, name), body);
  const check = (...args) => spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8' });
  return { git, put, check };
}

test('history scan catches a removed export without changing the index or logging private details', async t => {
  const { put, git, check } = await repo(t);
  const commit = () => git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    'commit', '-qm', 'Fixture');
  await put('safe.json', '{}');
  git('add', '.');
  commit();
  assert.equal(check('--history').status, 0);
  const file = 'private-name.txt';
  await put(file, JSON.stringify({ transactions: [{ note: 'hidden-marker' }], categories: [] }));
  git('add', file);
  commit();
  git('rm', '-q', file);
  commit();
  await put('unrelated.txt', 'local');
  git('add', '.');
  const before = git('ls-files', '-s', '-z');
  assert.equal(check().status, 0);
  const result = check('--history');
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /private-name|hidden-marker/);
  assert.equal(git('ls-files', '-s', '-z'), before);
});

test('history scan refuses a shallow checkout even if the latest snapshot is clean', async t => {
  const { put, git, check } = await repo(t);
  await put('safe.txt', 'ok');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture');
  assert.equal(check('--history').status, 0);
  await put('.git/shallow', git('rev-parse', 'HEAD'));
  assert.equal(check('--history').status, 2);
});

for (const name of ['report.ipynb', 'trippocket-backup-renamed.json']) {
  test('history scan rechecks an unchanged blob under ' + name, async t => {
    const { put, git, check } = await repo(t);
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    await put(name, '{}');
    git('add', '.');
    git('commit', '-qm', 'Blocked file');
    // rev-list visits the safe name first, then the original name of the same blob.
    git('mv', name, 'ordinary.json');
    git('commit', '-qm', 'Renamed');
    assert.equal(check().status, 0);
    assert.equal(check('--history').status, 1);
    assert.equal(check('--unknown').status, 2);
  });
}

test('checks the staged blob, not a local replacement, and logs neither path nor contents', async t => {
  const { put, git, check } = await repo(t);
  const filename = 'private-person\tновое имя\n1.JSON';
  await put(filename, '\ufeff' + JSON.stringify({
    version: 2, transactions: [{ note: 'sensitive-marker' }], categories: [], funds: [],
  }));
  git('add', '--', filename);
  const before = git('ls-files', '-s', '-z');
  await put(filename, '{}');
  const result = check();
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /private-person|sensitive-marker/);
  assert.equal(git('ls-files', '-s', '-z'), before);
  git('add', '--', filename);
  assert.equal(check().status, 0);
});

test('blocks renamed legacy, fund and row exports as well as forced standard names', async t => {
  const { put, git, check } = await repo(t);
  await put('legacy.txt', JSON.stringify({ expenses: [], trips: [] }));
  await put('fund.json', JSON.stringify({ funds: [], fundEntries: [] }));
  await put('records.json', JSON.stringify([{ spent_at: 20, category_id: 'a', amount: 1 }]));
  await put('TripPocket-Backup 1.JSON', 'incomplete');
  await put('trippocket-import.json', '{}');
  await put('trippocket-2026.csv', 'placeholder');
  await put('trippocket-metrics.html', '<p>report</p>');
  git('add', '-f', '.');
  const result = check();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /index: 7\./);
});

test('ignores unstaged private files and allows translation keys and project metadata', async t => {
  const { put, git, check } = await repo(t);
  await put('ru.json', JSON.stringify({ transactions: 'Записи', categories: 'Категории', expenses: {} }));
  await put('config.json', JSON.stringify({ version: 2, settings: [] }));
  git('add', '.');
  await put('trippocket-import.json', JSON.stringify({ transactions: [], trips: [] }));
  assert.equal(check().status, 0);
});

test('only accepts notebooks without saved results, attachments or widget state in the index', async t => {
  const { put, git, check } = await repo(t);
  const notebook = (cells, metadata = {}) => JSON.stringify({ nbformat: 4, cells, metadata });
  const clean = notebook([{ cell_type: 'markdown', source: ['Report'] },
    { cell_type: 'code', source: ['print(1)'], outputs: [] }]);
  const name = 'private-report.IPYNB';
  await put(name, notebook([{ cell_type: 'code', outputs: [{ text: 'sensitive-marker' }] }]));
  await put('chart.ipynb', notebook([{ cell_type: 'markdown', attachments: { plot: {} } }]));
  await put('widgets.ipynb', notebook([], { widgets: { state: {} } }));
  await put('invalid.ipynb', 'partial');
  await put('legacy.ipynb', JSON.stringify({ worksheets: [{ cells: [] }] }));
  git('add', '.');
  await put(name, clean);
  const result = check();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /index: 5\./);
  assert.doesNotMatch(result.stdout + result.stderr, /private-report|sensitive-marker/);
  git('rm', '-q', '--cached', '--', 'chart.ipynb', 'widgets.ipynb', 'invalid.ipynb', 'legacy.ipynb');
  git('add', '--', name);
  assert.equal(check().status, 0);
});
