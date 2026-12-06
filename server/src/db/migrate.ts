import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { createPgConfig } from './pool.js';
import type { SSLMode } from './ssl-mode.js';

export type MigrationOptions = {
  connectionString: string;
  sslMode: SSLMode;
  sslCaPath: string | null;
  statementTimeoutMs?: number;
  migrationsDir?: string;
  onLog?: (message: string) => void;
};

export type MigrationResult = {
  applied: string[];
  skipped: string[];
};

const MIGRATION_LOCK = 'trippocket:migrations:v1';

export function migrationsDirectory(): string {
  return fileURLToPath(new URL('../../migrations/', import.meta.url));
}

export function migrationFiles(directory = migrationsDirectory()): string[] {
  return readdirSync(directory)
    .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
}

export function checksumSql(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

export async function runMigrations(options: MigrationOptions): Promise<MigrationResult> {
  const directory = options.migrationsDir ?? migrationsDirectory();
  const files = migrationFiles(directory);
  if (files.length === 0) throw new Error('No migration files found');

  const client = new Client(
    createPgConfig({
      connectionString: options.connectionString,
      sslMode: options.sslMode,
      sslCaPath: options.sslCaPath,
      max: 1,
      connectionTimeoutMs: 5_000,
      statementTimeoutMs: options.statementTimeoutMs ?? 30_000,
      applicationName: 'trippocket-migrator',
    })
  );

  const applied: string[] = [];
  const skipped: string[] = [];

  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtextextended($1, 8810))', [MIGRATION_LOCK]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const existingResult = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM schema_migrations'
    );
    const existing = new Map(existingResult.rows.map((row) => [row.version, row.checksum]));

    for (const file of files) {
      const path = `${directory}${directory.endsWith('/') ? '' : '/'}${file}`;
      const sql = readFileSync(path, 'utf8');
      const checksum = checksumSql(sql);
      const previous = existing.get(file);

      if (previous !== undefined) {
        if (previous !== checksum) {
          throw new Error(`Migration ${file} changed after it was applied`);
        }
        skipped.push(file);
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
          [file, checksum]
        );
        await client.query('COMMIT');
        applied.push(file);
        options.onLog?.(`Applied migration ${file}`);
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve the original migration error.
        }
        throw error;
      }
    }
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 8810))', [MIGRATION_LOCK]);
    } catch {
      // Connection may already be broken; closing it releases the session lock.
    }
    await client.end();
  }

  return { applied, skipped };
}
