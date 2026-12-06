import type { Pool } from 'pg';
import type { Env } from '../config/env.js';

export type LimitDecision = {
  allowed: boolean;
  reason: string;
};

export type VerifyReservation = LimitDecision & {
  attemptId: string | null;
};

/**
 * Persistent abuse counters. All decisions happen inside PostgreSQL
 * SECURITY DEFINER functions under a transaction-scoped advisory lock.
 */
export class OtpRateLimiter {
  constructor(
    private readonly pool: Pool,
    private readonly limits: Env['otp']
  ) {}

  async consumeSend(email: string, ip: string): Promise<LimitDecision> {
    const result = await this.pool.query<{ allowed: boolean; reason: string }>(
      `SELECT allowed, reason
         FROM app_consume_otp_send($1, $2, $3, $4, $5, $6)`,
      [
        email,
        ip,
        this.limits.cooldownSeconds,
        this.limits.emailHourlyLimit,
        this.limits.ipHourlyLimit,
        this.limits.globalDailyLimit,
      ]
    );
    const row = result.rows[0];
    if (!row) throw new Error('OTP send limit function returned no row');
    return row;
  }

  async reserveVerify(email: string, ip: string): Promise<VerifyReservation> {
    const result = await this.pool.query<{
      allowed: boolean;
      reason: string;
      attempt_id: string | null;
    }>(
      `SELECT allowed, reason, attempt_id
         FROM app_reserve_otp_verify($1, $2, $3, $4, $5)`,
      [
        email,
        ip,
        this.limits.verifyWindowSeconds,
        this.limits.verifyEmailMax,
        this.limits.verifyIpMax,
      ]
    );
    const row = result.rows[0];
    if (!row) throw new Error('OTP verify limit function returned no row');
    return {
      allowed: row.allowed,
      reason: row.reason,
      attemptId: row.attempt_id,
    };
  }

  async recordVerifyResult(attemptId: string | null, success: boolean): Promise<void> {
    if (!attemptId) return;
    await this.pool.query('SELECT app_record_otp_verify_result($1, $2)', [
      attemptId,
      success,
    ]);
  }
}
