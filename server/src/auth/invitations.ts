import type { Pool } from 'pg';
import { isValidEmail, normalizeEmail } from '../lib/email.js';

type Access = 'member' | 'signup' | 'denied';

/** A null origin forces invitation-only access, including on the LAN test server. */
export class InvitationService {
  constructor(private readonly pool: Pool, private readonly origin: string | null = null) {}

  async registrationOpen(): Promise<boolean> {
    if (!this.origin) return false;
    const result = await this.pool.query<{ open: boolean }>(
      'SELECT app_registration_open($1) AS open', [this.origin]
    );
    return result.rows[0]?.open === true;
  }

  async access(email: string): Promise<Access> {
    const normalized = normalizeEmail(email);
    if (!isValidEmail(normalized)) return 'denied';
    const result = await this.pool.query<{ access: Access }>(
      'SELECT app_email_access($1, $2) AS access', [normalized, this.origin]
    );
    return result.rows[0]?.access ?? 'denied';
  }

  async canCreateSession(userId: string): Promise<boolean> {
    if (!userId) return false;
    const result = await this.pool.query<{ allowed: boolean }>(
      `SELECT "emailVerified" AND app_email_access(email, $2) IN ('member','signup') AS allowed
         FROM "user" WHERE id = $1`, [userId, this.origin]
    );
    return result.rows[0]?.allowed === true;
  }

  async isUserInvited(userId: string): Promise<boolean> {
    if (!userId) return false;
    // Once a session has committed, the user must be a member. Opening new
    // registrations never authorizes an old session or a revoked account.
    const result = await this.pool.query<{ invited: boolean }>(
      `SELECT "emailVerified" AND app_email_access(email, NULL) = 'member' AS invited
         FROM "user" WHERE id = $1`, [userId]
    );
    return result.rows[0]?.invited === true;
  }
}
