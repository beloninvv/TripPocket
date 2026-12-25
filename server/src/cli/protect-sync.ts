import { config as loadDotenv } from 'dotenv';
import { parseAdminEnv } from '../config/env.js';
import { createPool } from '../db/pool.js';
import { convertStorage } from '../sync/convert.js';
import { readWrappingKey } from '../sync/protection.js';

async function main() {
  loadDotenv({ path: process.env.ENV_FILE ?? '.env', quiet: true });
  const [action, flag, ...rest] = process.argv.slice(2);
  if ((action !== 'enable' && action !== 'rotate') ||
      (flag !== '--dry-run' && flag !== '--apply') || rest.length) {
    throw new Error('Invalid arguments');
  }
  const env = parseAdminEnv(process.env);
  const next = readWrappingKey(process.env.SYNC_NEXT_KEY_FILE ?? '');
  const current = action === 'rotate' ? readWrappingKey(process.env.SYNC_WRAPPING_KEY_FILE ?? '') : null;
  const pool = createPool({
    connectionString: env.adminDatabaseUrl, sslMode: env.databaseSslMode,
    sslCaPath: env.databaseSslCaPath, max: 1, connectionTimeoutMs: 5000,
    statementTimeoutMs: 60_000, applicationName: 'trippocket-protect-sync',
  });
  try {
    const owners = await convertStorage(pool, { current, next, apply: flag === '--apply' });
    console.log(`Sync protection ${action} ${flag} completed for ${owners} accounts`);
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  // Neither driver errors nor schema validation errors are safe to print.
  console.error('Sync protection failed. Check mode, key files, database and history. Verify state before retrying.');
  process.exitCode = 1;
});
