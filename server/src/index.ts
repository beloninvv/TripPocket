import { config as loadDotenv } from 'dotenv';
import { buildApp } from './app.js';
import { EnvValidationError, parseEnv } from './config/env.js';
import { createPool } from './db/pool.js';
import {
  assertBusinessRls,
  assertRuntimeRoleSafe,
  assertSchemaCurrent,
} from './db/role-safety.js';

function errorCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

async function main(): Promise<void> {
  loadDotenv({ path: process.env.ENV_FILE ?? '.env', quiet: true });

  const env = parseEnv(process.env);
  const pool = createPool({
    connectionString: env.databaseUrl,
    sslMode: env.databaseSslMode,
    sslCaPath: env.databaseSslCaPath,
    max: env.databasePoolMax,
    connectionTimeoutMs: env.databaseConnectionTimeoutMs,
    statementTimeoutMs: env.databaseStatementTimeoutMs,
    applicationName: 'trippocket-api',
    onError: (error) => {
      // Pool-level errors are not request scoped and may contain connection
      // details. Log only the error class.
      console.error(
        JSON.stringify({
          event: 'database_pool_error',
          errorName: error.name,
          errorCode: errorCode(error),
        })
      );
    },
  });

  try {
    await assertRuntimeRoleSafe(pool);
    await assertSchemaCurrent(pool);
    await assertBusinessRls(pool);

    const { app } = await buildApp({ env, pool });
    await app.listen({ host: env.host, port: env.port });
    app.log.info(
      { event: 'server_started', host: env.host, port: env.port },
      'TripPocket API listening'
    );

    let shuttingDown = false;
    const shutdown = async (signal: string): Promise<void> => {
      if (shuttingDown) return;
      shuttingDown = true;
      app.log.info({ event: 'server_shutdown', signal }, 'Shutting down');
      try {
        await app.close();
      } catch (error) {
        app.log.error(
          {
            event: 'server_shutdown_failed',
            errorName: error instanceof Error ? error.name : 'UnknownError',
            errorCode: errorCode(error),
          },
          'Shutdown failed'
        );
      } finally {
        await pool.end().catch(() => undefined);
      }
    };

    process.on('SIGINT', () => {
      void shutdown('SIGINT');
    });
    process.on('SIGTERM', () => {
      void shutdown('SIGTERM');
    });
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }
}

main().catch((error: unknown) => {
  if (error instanceof EnvValidationError) {
    console.error(error.message);
  } else {
    console.error(
      JSON.stringify({
        event: 'server_start_failed',
        errorName: error instanceof Error ? error.name : 'UnknownError',
        errorCode: errorCode(error),
      })
    );
  }
  process.exitCode = 1;
});
