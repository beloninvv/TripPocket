import { parseEnv } from '../config/env.js';
import { createPool } from '../db/pool.js';
import { assertBusinessRls, assertRuntimeRoleSafe, assertSchemaCurrent } from '../db/role-safety.js';
import { readWrappingKey } from '../sync/protection.js';
import { verifyStorage } from '../sync/verify.js';

async function main() {
  const target = process.env.TARGET_DATABASE ?? '';
  if (!/^trippocket(?:_restore_[a-z0-9_]+)?$/.test(target) || target.length > 63) {
    throw new Error('Invalid restore target');
  }
  const env = parseEnv(process.env);
  if (!env.sync.wrappingKeyFile) throw new Error('Key required');
  const key = readWrappingKey(env.sync.wrappingKeyFile);
  const url = new URL(env.databaseUrl);
  url.pathname = '/' + target;
  const pool = createPool({
    connectionString: url.toString(), sslMode: env.databaseSslMode, sslCaPath: env.databaseSslCaPath,
    max: 1, connectionTimeoutMs: 5000, statementTimeoutMs: 60000,
    applicationName: 'trippocket-restore-check',
  });
  try {
    await assertRuntimeRoleSafe(pool);
    await assertSchemaCurrent(pool);
    await assertBusinessRls(pool);
    const { accounts, changes } = await verifyStorage(pool, key, target);
    console.log(`Protected history verified: accounts=${accounts} changes=${changes}`);
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error('Protected history verification failed. Check target, key and snapshot integrity.');
  process.exitCode = 1;
});
