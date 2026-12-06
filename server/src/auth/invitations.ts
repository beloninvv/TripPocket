import type { Pool } from 'pg';
import { isValidEmail, normalizeEmail } from '../lib/email.js';

/**
 * Invitation checks run through SECURITY DEFINER functions. The runtime role
 * can check one address but cannot enumerate the allowlist.
 */
export class InvitationService {
  constructor(private readonly pool: Pool) {}

  async isInvited(email: string): Promise<boolean> {
    const normalized = normalizeEmail(email);
    if (!isValidEmail(normalized)) return false;
    const result = await this.pool.query<{ invited: boolean }>(
      'SELECT app_is_email_invited($1) AS invited',
      [normalized]
    );
    return result.rows[0]?.invited === true;
  }

  async isUserInvited(userId: string): Promise<boolean> {
    if (!userId) return false;
    const result = await this.pool.query<{ invited: boolean }>(
      `SELECT app_is_email_invited(u.email) AS invited
         FROM "user" u
        WHERE u.id = $1`,
      [userId]
    );
    return result.rows[0]?.invited === true;
  }
}
