import type { Pool, PoolClient } from 'pg';

export class TenantContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantContextError';
  }
}

/**
 * Runs a short transaction with a transaction-scoped tenant setting.
 *
 * SET LOCAL semantics are provided by set_config(..., true), so the setting is
 * automatically cleared on COMMIT/ROLLBACK and cannot leak into the next user
 * of a pooled connection. RLS policies on all business tables read app.owner_id.
 */
export async function withTenant<T>(
  pool: Pool,
  ownerId: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  if (typeof ownerId !== 'string' || ownerId.length === 0 || ownerId.length > 255) {
    throw new TenantContextError('A valid owner id is required');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.owner_id', $1, true)", [ownerId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve the original error.
    }
    throw error;
  } finally {
    client.release();
  }
}
