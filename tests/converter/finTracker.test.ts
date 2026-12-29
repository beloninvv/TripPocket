import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { parseBackup } from '../../src/services/backupImport';
import { reviewAndImport, summarizeBackup } from '../../src/services/backupReview';
import { readWalletSnapshot } from '../../src/services/walletSnapshot';
import {
  createLocalDb, insertCategory, insertFund, insertFundEntry, insertSphere, insertTemplate,
} from '../client-sync/helpers/fixtures';

const python = 'python3';
const dir = mkdtempSync(join(tmpdir(), 'trippocket-converter-'));
const book = join(dir, 'test.xlsx');
const input = join(dir, 'app.json');
const time = 1_700_000_000_000;
const app = { version: 2, trips: [], categories: [], transactions: [] };
const sphere = { id: 'custom', user_id: 'local', name: 'Спорт', icon: null,
  daily_limit: null, monthly_limit: 5000, is_default: 0, sort_order: 7 };
const category = { id: 'training', user_id: 'local', name: 'Тренировка', icon: null,
  sphere_id: sphere.id, kind: 'expense', is_default: 0, sort_order: 1 };
const expense = { id: 'payment', user_id: 'local', type: 'expense', amount: 25, currency: 'EUR',
  amount_home: 2500, rate_home: 100, amount_base: null, rate_used: null, category_id: category.id,
  sphere_id: sphere.id, trip_id: null, note: null, one_time: 0, spent_at: time, created_at: time };
const trip = { id: 'trip', user_id: 'local', name: 'Поездка', base_currency: 'USD',
  budget: null, start_date: null, end_date: null, created_at: time };
const rub = { key: 'base_currency', value: 'RUB' };
const eur = { key: 'base_currency', value: 'EUR' };
const fund = { id: 'new', user_id: 'local', name: 'Цель', currency: 'RUB',
  budget: null, goal: 500, target_date: null, created_at: time, is_archived: 1 };
const entry = { id: 'purchase', user_id: 'local', fund_id: fund.id, type: 'expense', amount: 20,
  source: null, note: null, spent_at: time, created_at: time, personal_amount: 7,
  is_return: 0, rate_home: null, home_currency: null };

before(() => {
  execFileSync(python, ['-c', `
from datetime import datetime
import sys
from openpyxl import Workbook
book = Workbook()
book.active.title = "Справочники"
for name in ("Повседневные", "Квартира", "Крупные", "Доходы"):
    book.create_sheet(name)
book["Повседневные"].append(["Дата", "Категория", "Сумма"])
book["Повседневные"].append([datetime(2026, 1, 10), "Еда", "1 234,50"])
book.save(sys.argv[1])
`, book]);
});
after(() => rmSync(dir, { recursive: true, force: true }));

function run(source: object | string | null, output: string) {
  const args = ['scripts/fin_tracker_to_backup.py', book, '-o', output];
  if (source !== null) {
    writeFileSync(input, typeof source === 'string' ? source : JSON.stringify(source));
    args.push('--app-backup', input);
  }
  const result = spawnSync(python, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

let sequence = 0;
function convert(source: object) {
  const output = join(dir, `merged-${sequence++}.json`);
  const result = run(source, output);
  assert.equal(result.status, 0, result.stderr);
  const data = parseBackup(readFileSync(output, 'utf8'));
  assert.ok('transactions' in data);
  return data;
}

async function restore(source: object) {
  const data = convert(source);
  const db = await createLocalDb(':memory:');
  try {
    await insertFund(db, 'old');
    await insertFundEntry(db, 'old-deposit', 'old');
    await insertSphere(db, 'saved-sphere');
    await insertCategory(db, 'saved-category', { sphere_id: 'saved-sphere' });
    await insertTemplate(db, 'saved-template', { category_id: 'saved-category' });
    await db.execAsync('DELETE FROM sync_dirty;');
    const before = await readWalletSnapshot(db);
    const result = await reviewAndImport(db, data, async () => true, () => {}, () => {});
    assert.ok(result);
    const after = await readWalletSnapshot(db);
    assert.deepEqual(after.templates, before.templates);
    assert.ok(after.categories.some(c => c.id === 'saved-category' && c.sphere_id === 'saved-sphere'));
    assert.ok(after.spheres.some(s => s.id === 'saved-sphere'));
    return { data, before, after };
  } finally { await db.closeAsync(); }
}

describe('Fin_tracker CLI and confirmed SQLite import', () => {
  it('keeps new wallet files private even under a permissive umask', { skip: process.platform === 'win32' }, () => {
    const output = join(dir, 'private.json');
    const previous = process.umask(0o022);
    try {
      const result = run(app, output);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(statSync(output).mode & 0o777, 0o600);
    } finally { process.umask(previous); }
  });

  it('still converts Excel alone without inventing sections or overwriting an earlier result', () => {
    const output = join(dir, 'excel.json');
    const result = run(null, output);
    assert.equal(result.status, 0, result.stderr);
    const original = readFileSync(output, 'utf8');
    const data = parseBackup(original);
    assert.ok('transactions' in data);
    assert.equal(data.transactions[0].amount_home, 1234.5);
    for (const key of ['funds', 'fundEntries', 'templates']) assert.ok(!(key in data));
    assert.notEqual(run(null, output).status, 0);
    assert.equal(readFileSync(output, 'utf8'), original);
  });

  for (const source of [{ version: 1, trips: [], expenses: [] }, app]) {
    it(`keeps funds and template dependencies for v${source.version} with omitted sections`, async () => {
      const { data, before, after } = await restore(source);
      assert.deepEqual(after.funds, before.funds);
      assert.deepEqual(after.fundEntries, before.fundEntries);
      for (const key of ['funds', 'fundEntries', 'templates']) assert.ok(!(key in data));
    });
  }

  it('keeps v1 trip amounts and accepts an omitted creation date', async () => {
    const { after } = await restore({ version: 1, trips: [trip],
      categories: [{ id: 'legacy', name: 'Метро', icon: null }],
      expenses: [{ id: 'fare', category_id: 'legacy', trip_id: trip.id, currency: 'EUR',
        amount: 10, amount_base: 11, rate_used: 1.1, spent_at: time }] });
    const fare = after.transactions.find(t => t.id === 'fare')!;
    assert.equal(fare.trip_id, trip.id);
    assert.equal(fare.created_at, time);
    assert.equal(fare.amount_base, 11);
    assert.equal(fare.rate_used, 1.1);
    assert.equal(fare.amount_home, null);
    const summary = summarizeBackup(after);
    assert.equal(summary.currency, 'RUB');
    assert.equal(summary.missingRates, 1);
    assert.equal(summary.months.reduce((sum, m) => sum + m.expense, 0), 1234.5);
  });

  for (const [label, source] of Object.entries({
    'matching EUR declarations': { ...app, homeCurrency: 'EUR', settings: [eur],
      spheres: [sphere], categories: [category],
      transactions: [{ ...expense, amount: 10, amount_home: 10, rate_home: 1 }] },
    'EUR in homeCurrency only': { ...app, homeCurrency: 'EUR' },
    'EUR in settings only': { ...app, settings: [eur] },
    'EUR in v1 settings': { version: 1, trips: [], expenses: [], settings: [eur] },
    'EUR header and RUB setting': { ...app, homeCurrency: 'EUR', settings: [rub] },
    'RUB header and EUR setting': { ...app, homeCurrency: 'RUB', settings: [eur] },
    'repeated base currency': { ...app, settings: [rub, rub] },
    'conflicting settings': { ...app, settings: [rub, eur] },
    'empty declaration': { ...app, homeCurrency: '' },
    'missing setting value': { ...app, settings: [{ key: 'base_currency' }] },
  })) {
    it(`rejects incompatible home currency before writing output (${label})`, () => {
      const output = join(dir, `currency-${sequence++}.json`);
      const result = run(source, output);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /RUB/);
      assert.equal(existsSync(output), false);
      assert.equal(readFileSync(input, 'utf8'), JSON.stringify(source));
    });
  }

  for (const declaration of [{ homeCurrency: 'RUB' }, { settings: [rub] },
    { homeCurrency: 'RUB', settings: [rub] }]) {
    it(`keeps RUB totals separate from EUR purchases and USD trips (${Object.keys(declaration)})`, async () => {
      const payment = { ...expense, trip_id: trip.id, amount_base: 27.5, rate_used: 1.1 };
      const { data, after } = await restore({ ...app, ...declaration, trips: [trip],
        categories: [category], spheres: [sphere], transactions: [payment] });
      for (const wallet of [data, after]) {
        const summary = summarizeBackup(wallet);
        assert.equal(summary.currency, 'RUB');
        assert.equal(summary.missingRates, 0);
        assert.equal(summary.months.reduce((sum, m) => sum + m.expense, 0), 1234.5 + 2500);
        assert.equal(wallet.trips[0].base_currency, 'USD');
        const tx = wallet.transactions.find(t => t.id === payment.id)!;
        assert.deepEqual([tx.currency, tx.amount, tx.amount_home, tx.rate_home, tx.amount_base, tx.rate_used],
          ['EUR', 25, 2500, 100, 27.5, 1.1]);
      }
    });
  }

  it('respects explicit empty lists', async () => {
    const { after } = await restore({ ...app, funds: [], fundEntries: [] });
    assert.deepEqual(after.funds, []);
    assert.deepEqual(after.fundEntries, []);
  });

  it('keeps archived funds and partial purchases unchanged', async () => {
    const { data, after } = await restore({ ...app, funds: [fund], fundEntries: [entry] });
    assert.deepEqual(data.funds, [fund]);
    assert.deepEqual(data.fundEntries, [entry]);
    assert.deepEqual(after.funds?.map(f => ({ ...f })), [fund]);
    assert.deepEqual(after.fundEntries?.map(e => ({ ...e })), [entry]);
  });

  it('keeps custom spheres, references and currency amounts while Excel wins duplicate IDs', async () => {
    const { after } = await restore({ ...app, spheres: [sphere, { ...sphere, id: 'unused' },
      { ...sphere, id: 'sphere_daily', is_default: 1, name: 'Повседневные' }],
      settings: [{ key: 'last_sphere', value: sphere.id }], categories: [category],
      transactions: [expense, { ...expense, id: 'xl_d_2' }] });
    assert.deepEqual({ ...after.spheres.find(s => s.id === sphere.id) }, sphere);
    assert.ok(after.spheres.some(s => s.id === 'unused'));
    assert.equal(after.spheres.filter(s => s.id === 'sphere_daily').length, 1);
    assert.equal(after.settings.find(s => s.key === 'last_sphere')?.value, sphere.id);
    assert.deepEqual({ ...after.categories.find(c => c.id === category.id) }, category);
    assert.deepEqual({ ...after.transactions.find(t => t.id === expense.id) }, { ...expense, payment_method: null });
    assert.equal(after.transactions.length, 2);
    const excel = after.transactions.find(t => t.id === 'xl_d_2')!;
    assert.equal(excel.amount_home, 1234.5);
    assert.equal(excel.sphere_id, 'sphere_daily');
  });

  for (const [label, patch] of Object.entries({
    'mixed journal versions': { expenses: [] },
    'non-list spheres': { spheres: {} },
    'funds only': { funds: [] },
    'entries only': { fundEntries: [] },
    'null funds': { funds: null, fundEntries: [] },
    'non-list entries': { funds: [], fundEntries: {} },
    'orphan purchase': { funds: [], fundEntries: [entry] },
    'invalid personal amount': { funds: [fund], fundEntries: [{ ...entry, personal_amount: 21 }] },
    'duplicate fund': { funds: [fund, fund], fundEntries: [] },
    'duplicate sphere': { spheres: [sphere, { ...sphere, name: 'Conflict' }] },
    'reserved custom sphere ID': { spheres: [{ ...sphere, id: 'sphere_daily' }] },
    'unknown category sphere': { categories: [category] },
    'unknown expense sphere': { categories: [{ ...category, sphere_id: null }], transactions: [expense] },
    'unknown last sphere': { settings: [{ key: 'last_sphere', value: 'missing' }] },
  })) {
    it(`rejects ${label} before creating output`, () => {
      const output = join(dir, `invalid-${sequence++}.json`);
      const result = run({ ...app, ...patch }, output);
      assert.notEqual(result.status, 0);
      assert.equal(existsSync(output), false);
    });
  }

  it('rejects repeated JSON keys before an empty list can hide a non-empty one', () => {
    const output = join(dir, 'repeated.json');
    const source = `{"transactions":[],"categories":[],"funds":[${JSON.stringify(fund)}],"funds":[],"fundEntries":[]}`;
    assert.notEqual(run(source, output).status, 0);
    assert.equal(existsSync(output), false);
  });

  it('never overwrites either input, even through links', () => {
    const original = readFileSync(book);
    const alias = join(dir, 'alias');
    const hard = join(dir, 'hard');
    writeFileSync(input, JSON.stringify(app));
    symlinkSync(input, alias);
    linkSync(book, hard);
    for (const output of [input, alias, book, hard]) {
      assert.notEqual(run(app, output).status, 0);
      assert.equal(readFileSync(input, 'utf8'), JSON.stringify(app));
      assert.deepEqual(readFileSync(book), original);
    }
  });
});
