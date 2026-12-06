import { config as loadDotenv } from 'dotenv';
import { parseAdminEnv, EnvValidationError } from '../config/env.js';
import { runMigrations } from './migrate.js';

async function main(): Promise<void> {
  loadDotenv({ path: process.env.ENV_FILE ?? '.env', quiet: true });
  const env = parseAdminEnv(process.env);
  const result = await runMigrations({
    connectionString: env.adminDatabaseUrl,
    sslMode: env.databaseSslMode,
    sslCaPath: env.databaseSslCaPath,
    onLog: (message) => console.log(message),
  });
  console.log(
    `Migrations complete: ${result.applied.length} applied, ${result.skipped.length} already applied`
  );
}

main().catch((error: unknown) => {
  if (error instanceof EnvValidationError) {
    console.error(error.message);
  } else if (error instanceof Error) {
    console.error(`Migration failed: ${error.message}`);
  } else {
    console.error('Migration failed');
  }
  process.exitCode = 1;
});
