import type { TurnstileConfig } from '../config/env.js';

export interface TurnstileVerifier {
  verify(token: string, remoteIp: string): Promise<boolean>;
}

type TurnstileSiteVerifyResponse = {
  success?: boolean;
  hostname?: string;
  action?: string;
  'error-codes'?: string[];
};

export type TurnstileRejection = {
  reason: 'http_error' | 'invalid_json' | 'not_successful' | 'hostname_mismatch' | 'action_mismatch' | 'timeout';
  errorCodes: string[];
};

/**
 * Validates the token server-side with Cloudflare. Both the hostname and the
 * widget action are checked; the token itself is never logged.
 */
export class CloudflareTurnstileVerifier implements TurnstileVerifier {
  constructor(
    private readonly config: TurnstileConfig,
    private readonly options: {
      fetchImpl?: typeof fetch;
      onRejection?: (rejection: TurnstileRejection) => void;
    } = {}
  ) {}

  async verify(token: string, remoteIp: string): Promise<boolean> {
    if (!token) return false;
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const body = new URLSearchParams({
      secret: this.config.secretKey,
      response: token,
      remoteip: remoteIp,
    });

    let response: Response;
    try {
      response = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch {
      this.options.onRejection?.({ reason: 'timeout', errorCodes: [] });
      return false;
    }

    if (!response.ok) {
      this.options.onRejection?.({ reason: 'http_error', errorCodes: [] });
      return false;
    }

    let data: TurnstileSiteVerifyResponse;
    try {
      data = (await response.json()) as TurnstileSiteVerifyResponse;
    } catch {
      this.options.onRejection?.({ reason: 'invalid_json', errorCodes: [] });
      return false;
    }

    const errorCodes = Array.isArray(data['error-codes']) ? data['error-codes'] : [];
    if (data.success !== true) {
      this.options.onRejection?.({ reason: 'not_successful', errorCodes });
      return false;
    }
    if (data.hostname !== this.config.expectedHostname) {
      this.options.onRejection?.({ reason: 'hostname_mismatch', errorCodes });
      return false;
    }
    if (data.action !== this.config.expectedAction) {
      this.options.onRejection?.({ reason: 'action_mismatch', errorCodes });
      return false;
    }
    return true;
  }
}
