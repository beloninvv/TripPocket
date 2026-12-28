import type { Pool } from 'pg';
import { AUTH_TABLES, BUSINESS_TABLES, EXPECTED_MIGRATIONS, METRICS_TABLES, SYNC_TABLES } from './schema.js';

export class DatabaseSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseSafetyError';
  }
}

type RoleRow = {
  rolsuper: boolean;
  rolbypassrls: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
};

/**
 * Startup/readiness guard. The runtime role is deliberately not a superuser,
 * not a table owner, not BYPASSRLS and has no CREATE privilege on public.
 * Failing closed here is safer than silently running without tenant RLS.
 */
export async function assertRuntimeRoleSafe(pool: Pool): Promise<void> {
  const roleResult = await pool.query<RoleRow>(
    `SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
       FROM pg_roles
      WHERE rolname = current_user`
  );
  const role = roleResult.rows[0];
  if (!role) throw new DatabaseSafetyError('Runtime database role is not visible');
  if (role.rolsuper) throw new DatabaseSafetyError('Runtime database role must not be a superuser');
  if (role.rolbypassrls) throw new DatabaseSafetyError('Runtime database role must not have BYPASSRLS');
  if (role.rolcreatedb) throw new DatabaseSafetyError('Runtime database role must not have CREATEDB');
  if (role.rolcreaterole) throw new DatabaseSafetyError('Runtime database role must not have CREATEROLE');

  const ownedResult = await pool.query<{ relname: string }>(
    `SELECT c.relname
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_roles r ON r.oid = c.relowner
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
        AND r.rolname = current_user
      LIMIT 1`
  );
  if (ownedResult.rows.length > 0) {
    throw new DatabaseSafetyError('Runtime database role must not own tables');
  }

  const createResult = await pool.query<{ can_create: boolean }>(
    `SELECT has_schema_privilege(current_user, 'public', 'CREATE') AS can_create`
  );
  if (createResult.rows[0]?.can_create) {
    throw new DatabaseSafetyError('Runtime database role must not have CREATE on schema public');
  }

  const metrics = await pool.query<{ unsafe: boolean }>(
    `SELECT has_function_privilege(current_user, p.oid, 'EXECUTE') AS unsafe
       FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('trippocket_metrics_report', 'trippocket_prune_metrics', 'trippocket_pilot_report', 'trippocket_prune_events')`
  );
  if (metrics.rows.some(row => row.unsafe)) {
    throw new DatabaseSafetyError('Runtime role must not have administrative metrics access');
  }
  const registration = await pool.query<{ unsafe: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('registration_policy','blocked_emails','signup_notices')
          AND has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE')
     ) AS unsafe`
  );
  if (registration.rows[0]?.unsafe !== false) {
    throw new DatabaseSafetyError('Runtime role must not have direct registration table access');
  }
}

export async function assertBusinessRls(pool: Pool): Promise<void> {
  const tenantTables = [...BUSINESS_TABLES, ...SYNC_TABLES, ...METRICS_TABLES];
  const result = await pool.query<{
    relname: string;
    relrowsecurity: boolean;
    relforcerowsecurity: boolean;
  }>(
    `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = ANY($1::text[])`,
    [tenantTables]
  );

  const byName = new Map(result.rows.map((row) => [row.relname, row]));
  for (const table of tenantTables) {
    const row = byName.get(table);
    if (!row) throw new DatabaseSafetyError(`Tenant table ${table} is missing; run migrations`);
    if (!row.relrowsecurity || !row.relforcerowsecurity) {
      throw new DatabaseSafetyError(`Row level security is not forced on tenant table ${table}`);
    }
  }
}

export async function assertSchemaCurrent(pool: Pool): Promise<void> {
  let rows: { version: string }[];
  try {
    const result = await pool.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version'
    );
    rows = result.rows;
  } catch {
    throw new DatabaseSafetyError('schema_migrations is missing; run migrations');
  }

  const applied = new Set(rows.map((row) => row.version));
  const missing = EXPECTED_MIGRATIONS.filter((version) => !applied.has(version));
  if (missing.length > 0) {
    throw new DatabaseSafetyError(`Database schema is not current; missing: ${missing.join(', ')}`);
  }
  const { rows: registration } = await pool.query<{ safe: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_trigger
                     WHERE tgrelid = 'public.session'::regclass
                       AND tgname = 'signup_after_verified_session' AND tgenabled = 'O') AS safe`
  );
  if (!registration[0]?.safe) throw new DatabaseSafetyError('Registration protection is unavailable');

  // A dropped or renamed auth table would otherwise surface only on the first
  // sign-in attempt. readiness deliberately fails closed instead.
  for (const table of AUTH_TABLES) {
    const exists = await pool.query<{ present: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS present',
      [`public."${table}"`]
    );
    if (exists.rows[0]?.present !== true) {
      throw new DatabaseSafetyError(`Auth table ${table} is missing; run migrations`);
    }
  }
}
