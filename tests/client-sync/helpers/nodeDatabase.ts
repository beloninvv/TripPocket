import { DatabaseSync } from 'node:sqlite';
import type { SqlValue, SyncDatabase, SyncRunResult } from '../../../src/sync/db';

/**
 * Real SQLite adapter backed by node:sqlite. It implements the same structural
 * surface as expo-sqlite so the production migrations, triggers and sync core
 * run unmodified in tests.
 */
export class NodeSyncDatabase implements SyncDatabase {
  readonly raw: DatabaseSync;
  private inTransaction = false;

  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    this.raw.exec('PRAGMA foreign_keys = ON;');
  }

  async execAsync(source: string): Promise<void> {
    this.raw.exec(source);
  }

  async runAsync(sql: string, params: SqlValue[] = []): Promise<SyncRunResult> {
    const statement = this.raw.prepare(sql);
    const result = statement.run(...(params as never[]));
    return {
      changes: Number(result.changes),
      lastInsertRowId: Number(result.lastInsertRowid),
    };
  }

  async getFirstAsync<T>(sql: string, params: SqlValue[] = []): Promise<T | null> {
    const statement = this.raw.prepare(sql);
    const row = statement.get(...(params as never[]));
    return (row as T | undefined) ?? null;
  }

  async getAllAsync<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    const statement = this.raw.prepare(sql);
    return statement.all(...(params as never[])) as T[];
  }

  async withTransactionAsync(task: () => Promise<void>): Promise<void> {
    if (this.inTransaction) throw new Error('Nested transaction is not supported by the test adapter');
    this.raw.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      await task();
      this.raw.exec('COMMIT');
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  async closeAsync(): Promise<void> {
    this.raw.close();
  }
}
