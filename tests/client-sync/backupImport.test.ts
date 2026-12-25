import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  importBackupV1,
  importBackupV2,
  parseBackup,
  validateBackupV2,
  type BackupV1,
  type BackupV2,
} from '../../src/services/backupImport';
import { createLocalDb, dbPath, insertFund, insertFundEntry, insertTemplate, insertCategory, insertSphere, countRows, tempDir } from './helpers/fixtures';

function emptyV2(overrides: Partial<BackupV2> = {}): BackupV2 {
  return {
    version: 2,
    exportedAt: 1_700_000_000_000,
    homeCurrency: 'RUB',
    trips: [],
    transactions: [],
    categories: [],
    spheres: [],
    settings: [],
    rates: [],
    ...overrides,
  };
}

function emptyV1(overrides: Partial<BackupV1> = {}): BackupV1 {
  return {
    version: 1,
    trips: [],
    expenses: [],
    categories: [],
    settings: [],
    ...overrides,
  };
}

describe('backup import fund handling', () => {
  it('keeps existing funds when an older v2 backup has no funds field', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertFund(db, 'fund_keep', { name: 'Отпуск', goal: 100_000 });
    await insertFundEntry(db, 'entry_keep', 'fund_keep');

    const backup = emptyV2();
    assert.equal('funds' in backup, false);

    const result = await importBackupV2(db, backup);

    assert.deepEqual(result, { trips: 0, expenses: 0 });
    assert.equal(await countRows(db, 'funds'), 1);
    assert.equal(await countRows(db, 'fund_entries'), 1);
    const fund = await db.getFirstAsync<{ name: string; goal: number }>(
      'SELECT name, goal FROM funds WHERE id = ?',
      ['fund_keep']
    );
    assert.equal(fund?.name, 'Отпуск');
    assert.equal(fund?.goal, 100_000);
    await db.closeAsync();
  });

  it('replaces funds only when the v2 backup contains a funds array', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertFund(db, 'fund_old', { name: 'Старая' });
    await insertFundEntry(db, 'entry_old', 'fund_old');

    const backup = emptyV2({
      homeCurrency: 'RUB',
      funds: [
        {
          id: 'fund_new',
          user_id: 'local',
          name: 'Новая',
          currency: 'RUB',
          budget: null,
          goal: 50_000,
          target_date: null,
          created_at: 1_700_000_000_000,
        },
      ],
      fundEntries: [],
    });

    await importBackupV2(db, backup);

    assert.equal(await countRows(db, 'funds'), 1);
    assert.equal(await countRows(db, 'fund_entries'), 0);
    const fund = await db.getFirstAsync<{ name: string; goal: number }>(
      'SELECT name, goal FROM funds WHERE id = ?',
      ['fund_new']
    );
    assert.equal(fund?.name, 'Новая');
    assert.equal(fund?.goal, 50_000);
    await db.closeAsync();
  });

  it('keeps funds when importing a legacy v1 backup', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertFund(db, 'fund_v1', { name: 'Копилка' });
    await insertFundEntry(db, 'entry_v1', 'fund_v1');

    const result = await importBackupV1(db, emptyV1());

    assert.deepEqual(result, { trips: 0, expenses: 0 });
    assert.equal(await countRows(db, 'funds'), 1);
    assert.equal(await countRows(db, 'fund_entries'), 1);
    await db.closeAsync();
  });
});

const category = {
  id: 'cat_new',
  user_id: 'local',
  name: 'Еда',
  icon: 'restaurant-outline',
  is_default: 0,
  sort_order: 0,
  kind: 'expense' as const,
  sphere_id: null,
};

describe('backup import template handling', () => {
  it('keeps template dependencies and their kind when importing a legacy v1 file', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertSphere(db, 'legacy_sphere');
    await insertCategory(db, 'legacy_category', { kind: 'income', sphere_id: 'legacy_sphere' });
    await insertTemplate(db, 'legacy_template', { category_id: 'legacy_category' });
    await importBackupV1(db, emptyV1());
    const category = await db.getFirstAsync<{ kind: string; sphere_id: string }>(
      'SELECT kind, sphere_id FROM categories WHERE id = ?', ['legacy_category']
    );
    assert.equal(category?.kind, 'income');
    assert.equal(category?.sphere_id, 'legacy_sphere');
    assert.equal(await countRows(db, 'templates'), 1);
    await db.closeAsync();
  });

  it('rolls back imported rows and dirty markers when the persisted data violates sync limits', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertFund(db, 'fund_keep');
    const dirtyBefore = await countRows(db, 'sync_dirty');
    await assert.rejects(() => importBackupV2(db, emptyV2({
      categories: [{ ...category, name: 'x'.repeat(201) }], funds: [], fundEntries: [],
    })));
    assert.equal(await countRows(db, 'funds'), 1);
    assert.equal(await countRows(db, 'sync_dirty'), dirtyBefore);
    assert.equal(await db.getFirstAsync('SELECT id FROM categories WHERE id = ?', ['cat_new']), null);
    await db.closeAsync();
  });

  it('rejects malformed JSON and non-object payloads before import', () => {
    assert.throws(() => parseBackup('{not json'), /INVALID_BACKUP_JSON/);
    assert.throws(() => parseBackup('null'), /INVALID_BACKUP_JSON/);
    assert.throws(() => parseBackup('[]'), /INVALID_BACKUP_JSON/);
    assert.throws(() => parseBackup('{"version":3}'), /INVALID_BACKUP_JSON/);
  });

  it('imports templates together with the categories they reference', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertTemplate(db, 'tpl_old', { name: 'Старый шаблон' });

    await importBackupV2(
      db,
      emptyV2({
        categories: [category],
        templates: [
          {
            id: 'tpl_new',
            user_id: 'someone-else',
            name: 'Обед',
            amount: 450,
            currency: 'RUB',
            category_id: 'cat_new',
            note: null,
            sort_order: 3,
          },
        ],
      })
    );

    assert.equal(await countRows(db, 'templates'), 1);
    const template = await db.getFirstAsync<{
      id: string;
      name: string;
      amount: number;
      currency: string;
      category_id: string;
      sort_order: number;
      user_id: string;
    }>('SELECT * FROM templates', []);
    assert.deepEqual(template ? { ...template } : null, {
      id: 'tpl_new',
      user_id: 'local',
      name: 'Обед',
      amount: 450,
      currency: 'RUB',
      category_id: 'cat_new',
      note: null,
      sort_order: 3,
    });
    await db.closeAsync();
  });

  it('keeps existing templates when an older backup has no templates field', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertSphere(db, 'sphere_original');
    await insertCategory(db, 'cat_gone', { name: 'Original category', sphere_id: 'sphere_original' });
    await insertTemplate(db, 'tpl_keep', {
      name: 'Кофе',
      amount: 200,
      currency: 'RUB',
      category_id: 'cat_gone',
      sort_order: 7,
    });

    await importBackupV2(db, emptyV2({ categories: [category] }));

    assert.equal(await countRows(db, 'templates'), 1);
    const template = await db.getFirstAsync<{
      id: string;
      name: string;
      amount: number;
      category_id: string;
      sort_order: number;
    }>('SELECT id, name, amount, category_id, sort_order FROM templates', []);
    assert.equal(template?.id, 'tpl_keep');
    assert.equal(template?.name, 'Кофе');
    assert.equal(template?.amount, 200);
    assert.equal(template?.category_id, 'cat_gone');
    assert.equal((await db.getFirstAsync<{ name: string }>('SELECT name FROM categories WHERE id = ?', ['cat_gone']))?.name, 'Original category');
    assert.ok(await db.getFirstAsync('SELECT id FROM spheres WHERE id = ?', ['sphere_original']));
    assert.equal(template?.sort_order, 7);
    await db.closeAsync();
  });

  it('rejects an invalid backup before deleting existing data', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertTemplate(db, 'tpl_keep', { name: 'Кофе', category_id: 'cat_old' });
    await insertFund(db, 'fund_keep', { name: 'Копилка' });

    const invalid = emptyV2({
      categories: [category],
      templates: [
        {
          id: 'tpl_bad',
          user_id: 'local',
          name: 'Плохой',
          amount: Number.POSITIVE_INFINITY,
          currency: 'RUB',
          category_id: 'cat_new',
          note: null,
          sort_order: 0,
        },
      ],
    });
    assert.throws(() => validateBackupV2(invalid), /Invalid backup file/);
    await assert.rejects(() => importBackupV2(db, invalid), /Invalid backup file/);

    assert.equal(await countRows(db, 'templates'), 1);
    assert.equal(await countRows(db, 'funds'), 1);
    await db.closeAsync();
  });

  it('rejects a template that points at an unknown category before writing', async () => {
    const dir = await tempDir();
    const db = await createLocalDb(dbPath(dir));
    await insertTemplate(db, 'tpl_keep', { name: 'Кофе', category_id: 'cat_old' });

    const invalid = emptyV2({
      categories: [category],
      templates: [
        {
          id: 'tpl_bad',
          user_id: 'local',
          name: 'Плохой',
          amount: 1,
          currency: 'RUB',
          category_id: 'cat_missing',
          note: null,
          sort_order: 0,
        },
      ],
    });
    await assert.rejects(() => importBackupV2(db, invalid), /unknown category/);
    assert.equal(await countRows(db, 'templates'), 1);
    await db.closeAsync();
  });
});
