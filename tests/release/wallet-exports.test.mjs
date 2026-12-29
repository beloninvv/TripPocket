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
  const check = () => spawnSync(process.execPath, [script], { cwd, env, encoding: 'utf8' });
  return { git, put, check };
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
