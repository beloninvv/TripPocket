import nodemailer, { type Transporter } from 'nodemailer';
import type { SmtpConfig } from '../config/env.js';

export type OtpMessage = {
  email: string;
  otp: string;
  type: 'sign-in' | 'email-verification' | 'forget-password' | 'change-email';
  expiresInSeconds: number;
};

export interface Mailer {
  sendOtp(message: OtpMessage): Promise<void>;
  sendSignupNotice?(message: SignupNotice): Promise<void>;
}

export type SignupNotice = { recipient: string; address: string; noticeId: string };

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export class SmtpMailer implements Mailer {
  private readonly transporter: Transporter;

  constructor(private readonly config: SmtpConfig) {
    this.transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      requireTLS: config.requireTls,
      auth:
        config.user && config.pass
          ? {
              user: config.user,
              pass: config.pass,
            }
          : undefined,
      tls: {
        rejectUnauthorized: config.rejectUnauthorized,
      },
      connectionTimeout: config.connectionTimeoutMs,
      greetingTimeout: config.greetingTimeoutMs,
      socketTimeout: config.socketTimeoutMs,
      pool: false,
      debug: false,
      logger: false,
    });
  }

  async sendSignupNotice({ recipient, address, noticeId }: SignupNotice): Promise<void> {
    // Never interpolate user input in a header. Plain text only, separate
    // envelope from the sign-in code, and a stable id for explicit retries.
    await this.transporter.sendMail({
      from: this.config.from,
      to: recipient,
      subject: 'TripPocket · новая регистрация',
      messageId: `<signup-${noticeId}@${this.config.from.split('@').at(-1)!.replace(/>$/, '')}>`,
      text: `Пользователь подтвердил адрес почты и впервые вошёл в TripPocket.\n\n${address}`,
    });
  }

  async sendOtp(message: OtpMessage): Promise<void> {
    if (message.type !== 'sign-in') {
      throw new Error('Unsupported OTP message type');
    }
    const minutes = Math.max(1, Math.round(message.expiresInSeconds / 60));
    const text = [
      'Your TripPocket sign-in code',
      '',
      message.otp,
      '',
      `The code expires in ${minutes} minutes and can be used once.`,
      'If you did not request this code, you can ignore this email.',
    ].join('\n');

    const html = [
      '<p>Your TripPocket sign-in code:</p>',
      `<p style="font-size:28px;font-weight:700;letter-spacing:4px">${escapeHtml(message.otp)}</p>`,
      `<p>The code expires in ${minutes} minutes and can be used once.</p>`,
      '<p>If you did not request this code, you can ignore this email.</p>',
    ].join('');

    await this.transporter.sendMail({
      from: this.config.from,
      to: message.email,
      replyTo: this.config.replyTo ?? undefined,
      subject: 'TripPocket sign-in code',
      text,
      html,
    });
  }
}
