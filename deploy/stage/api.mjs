// Mounted only in the isolated LAN Compose project. Never bundled in the server image.
import { chmodSync, writeFileSync, renameSync } from 'node:fs';
import { buildApp } from './dist/app.js';
import { parseEnv } from './dist/config/env.js';
import { createPool } from './dist/db/pool.js';
import { assertBusinessRls, assertRuntimeRoleSafe, assertSchemaCurrent } from './dist/db/role-safety.js';

const env = parseEnv(process.env);
if (process.env.NODE_ENV !== 'test' || !env.authTestMode || env.smtp || env.turnstile ||
    !/^https:\/\/192\.168\.\d+\.\d+:8443$/.test(env.publicOrigin)) {
  throw new Error('LAN test configuration required');
}
const pool = createPool({
  connectionString: env.databaseUrl, sslMode: env.databaseSslMode, sslCaPath: env.databaseSslCaPath,
  max: env.databasePoolMax, connectionTimeoutMs: env.databaseConnectionTimeoutMs,
  statementTimeoutMs: env.databaseStatementTimeoutMs, applicationName: 'trippocket-stage',
});
await assertRuntimeRoleSafe(pool);
await assertSchemaCurrent(pool);
await assertBusinessRls(pool);
const { app } = await buildApp({ env, pool, turnstile: null, mailer: {
  async sendOtp({email, type, otp}) {
    if (!['iphone@trippocket.test', 'smoke@trippocket.test'].includes(email) || type !== 'sign-in') {
      throw new Error('Only LAN test accounts allowed');
    }
    const file = email === 'iphone@trippocket.test' ? '/otp/iphone.otp' : '/tmp/smoke.otp';
    writeFileSync(file + '.new', otp + '\n', {mode: 0o600});
    if (file.startsWith('/otp/')) chmodSync(file + '.new', 0o640);
    renameSync(file + '.new', file);
  },
}});
await app.listen({host: env.host, port: env.port});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  await app.close();
  await pool.end();
});
