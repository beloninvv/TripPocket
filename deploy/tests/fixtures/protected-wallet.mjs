// Run through stdin in the disposable API container. No real OTPs or operator credentials.
import assert from 'node:assert/strict';
import { createPool } from './dist/db/pool.js';
import { normalizeOperation } from './dist/sync/entities.js';
import { readWrappingKey } from './dist/sync/protection.js';
import { pullChanges, pushOperations } from './dist/sync/service.js';

const { STEP, DB } = process.env;
assert.ok(['seed', 'edit', 'read'].includes(STEP));
assert.ok(['trippocket', 'trippocket_restore_protected'].includes(DB));
const url = new URL(process.env.DATABASE_URL);
url.pathname = '/' + DB;
const pool = createPool({
  connectionString: url.toString(), sslMode: 'verify-full', sslCaPath: process.env.DATABASE_SSL_CA_PATH,
  max: 1, connectionTimeoutMs: 5000, statementTimeoutMs: 10000, applicationName: 'test-protected-wallet',
});
const key = STEP === 'seed' ? null : readWrappingKey(process.env.SYNC_WRAPPING_KEY_FILE);
try {
  assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db, DB);
  for (const owner of ['wallet-a', 'wallet-b']) {
    const category = normalizeOperation({
      entity: 'categories', key: 'food', operationId: 'category', kind: 'put', baseVersion: '0',
      data: { name: 'Cafe', icon: null, is_default: false, sort_order: 0, kind: 'expense', sphere_id: null },
    });
    const purchase = (version) => normalizeOperation({
      entity: 'transactions', key: 'purchase', operationId: 'purchase-' + version,
      kind: 'put', baseVersion: String(version),
      data: {
        amount: owner === 'wallet-a' ? '123456789012345.6700' : '0.0020',
        currency: 'RUB', category_id: 'food', type: 'expense', amount_home: null, rate_home: null,
        amount_base: null, rate_used: null, sphere_id: null, trip_id: null, one_time: false,
        note: 'protected-' + owner + '-' + version, spent_at: 1700000000000, created_at: 1700000000000,
      },
    });
    const ops = [category, purchase(0), purchase(1)];
    if (STEP === 'seed') await pushOperations(pool, owner, ops.slice(0, 2), key);
    if (STEP === 'edit') await pushOperations(pool, owner, ops.slice(2), key);
    if (STEP === 'read') {
      const page = await pullChanges(pool, owner, 0n, 100, key);
      assert.equal(page.nextCursor, '3');
      assert.deepEqual(page.changes.map(change => change.data), ops.map(op => op.data));
      const replay = await pushOperations(pool, owner, ops, key);
      assert.equal(replay.cursor, '3');
      assert.ok(replay.results.every(result => result.replayed));
    }
  }
  console.log('ok: two isolated wallets, ' + STEP + ' on ' + DB);
} finally {
  await pool.end();
}
