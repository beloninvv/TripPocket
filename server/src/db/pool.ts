import { readFileSync } from 'node:fs';
import { Pool, type PoolConfig } from 'pg';
import type { SSLMode } from './ssl-mode.js';

export type PoolOptions = {
  connectionString: string;
  sslMode: SSLMode;
  sslCaPath: string | null;
  max: number;
  connectionTimeoutMs: number;
  statementTimeoutMs: number;
  applicationName: string;
  onError?: (error: Error) => void;
};

export function createPgConfig(options: PoolOptions): PoolConfig {
  let connectionString = options.connectionString;
  try {
    const url = new URL(connectionString);
    for (const key of ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert']) {
      url.searchParams.delete(key);
    }
    connectionString = url.toString();
  } catch {
    // Let pg surface the invalid connection string without echoing it.
  }

  let ssl: PoolConfig['ssl'] = false;
  if (options.sslMode !== 'disable') {
    const ca = options.sslCaPath ? readFileSync(options.sslCaPath, 'utf8') : undefined;
    ssl = {
      rejectUnauthorized: options.sslMode === 'verify-full',
      ...(ca ? { ca } : {}),
    };
  }

  return {
    connectionString,
    ssl,
    max: options.max,
    connectionTimeoutMillis: options.connectionTimeoutMs,
    statement_timeout: options.statementTimeoutMs,
    idle_in_transaction_session_timeout: Math.max(15_000, options.statementTimeoutMs),
    lock_timeout: Math.max(5_000, options.statementTimeoutMs),
    application_name: options.applicationName,
  };
}

export function createPool(options: PoolOptions): Pool {
  const pool = new Pool(createPgConfig(options));
  pool.on('error', (error) => {
    options.onError?.(error);
  });
  return pool;
}
