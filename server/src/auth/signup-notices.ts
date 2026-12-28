import type { FastifyBaseLogger } from 'fastify';
import type { Pool } from 'pg';
import { isValidEmail } from '../lib/email.js';
import type { SignupNotice } from './mailer.js';

type NoticeRow = { notice_id: string; address: string; recipient: string };

// A 4xx SMTP reply explicitly declined the delivery. Unknown outcomes
// (including a disconnect after DATA) must not duplicate a delivered email.
function rejectedTemporarily(error: unknown): boolean {
  const code = (error as { responseCode?: unknown } | null)?.responseCode;
  return typeof code === 'number' && code >= 400 && code < 500;
}

export class SignupNotices {
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly pool: Pool,
    private readonly origin: string,
    private readonly send: (notice: SignupNotice) => Promise<void>,
    private readonly log: Pick<FastifyBaseLogger, 'error'>
  ) {}

  start(): void {
    this.timer = setInterval(() => this.wake(), 60_000);
    this.timer.unref();
    this.wake();
  }

  wake(): void {
    if (this.active || this.stopped) return;
    this.active = this.drain()
      .catch(() => this.log.error({ event: 'signup_queue_unavailable' }, 'Check signup delivery queue'))
      .finally(() => { this.active = undefined; });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    await this.active;
  }

  async drain(): Promise<void> {
    // Bound a single pass and keep SMTP latency outside the login response.
    for (let count = 0; count < 10 && !this.stopped; count++) {
      const { rows } = await this.pool.query<NoticeRow>(
        'SELECT * FROM app_take_signup_notice($1)', [this.origin]
      );
      const row = rows[0];
      if (!row) return;
      let status: 'sent' | 'failed' | 'retry';
      try {
        if (!isValidEmail(row.address) || !isValidEmail(row.recipient)) {
          throw new Error('Invalid notification address');
        }
        await this.send({ address: row.address, recipient: row.recipient, noticeId: row.notice_id });
        status = 'sent';
      } catch (error) {
        status = rejectedTemporarily(error) ? 'retry' : 'failed';
        this.log.error({ event: 'signup_notice_delivery_error', status }, 'Check signup delivery queue');
      }
      await this.pool.query('SELECT app_finish_signup_notice($1, $2)', [row.notice_id, status]);
    }
  }
}
