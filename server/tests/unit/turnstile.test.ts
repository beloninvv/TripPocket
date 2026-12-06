import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CloudflareTurnstileVerifier,
  type TurnstileRejection,
} from '../../src/auth/turnstile.js';

const config = {
  siteKey: 'site',
  secretKey: 'server-secret',
  expectedHostname: 'trippocket.example',
  expectedAction: 'trippocket-otp',
  timeoutMs: 1_000,
};

function verifierWith(
  response: Response | (() => Promise<Response>),
  rejections: TurnstileRejection[] = []
): CloudflareTurnstileVerifier {
  const fetchImpl = (async () =>
    typeof response === 'function' ? response() : response) as typeof fetch;
  return new CloudflareTurnstileVerifier(config, {
    fetchImpl,
    onRejection: (rejection) => rejections.push(rejection),
  });
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Cloudflare Turnstile verification', () => {
  it('accepts a token with the expected hostname and action', async () => {
    const verifier = verifierWith(
      jsonResponse({
        success: true,
        hostname: config.expectedHostname,
        action: config.expectedAction,
      })
    );
    assert.equal(await verifier.verify('token', '203.0.113.10'), true);
  });

  it('rejects a successful token for another hostname', async () => {
    const rejections: TurnstileRejection[] = [];
    const verifier = verifierWith(
      jsonResponse({
        success: true,
        hostname: 'evil.example',
        action: config.expectedAction,
      }),
      rejections
    );
    assert.equal(await verifier.verify('token', '203.0.113.10'), false);
    assert.equal(rejections[0]?.reason, 'hostname_mismatch');
  });

  it('rejects a successful token for another action', async () => {
    const rejections: TurnstileRejection[] = [];
    const verifier = verifierWith(
      jsonResponse({
        success: true,
        hostname: config.expectedHostname,
        action: 'contact-form',
      }),
      rejections
    );
    assert.equal(await verifier.verify('token', '203.0.113.10'), false);
    assert.equal(rejections[0]?.reason, 'action_mismatch');
  });

  it('rejects an unsuccessful verification response', async () => {
    const rejections: TurnstileRejection[] = [];
    const verifier = verifierWith(
      jsonResponse({
        success: false,
        hostname: config.expectedHostname,
        action: config.expectedAction,
        'error-codes': ['invalid-input-response'],
      }),
      rejections
    );
    assert.equal(await verifier.verify('token', '203.0.113.10'), false);
    assert.equal(rejections[0]?.reason, 'not_successful');
    assert.deepEqual(rejections[0]?.errorCodes, ['invalid-input-response']);
  });

  it('fails closed when the network request throws', async () => {
    const rejections: TurnstileRejection[] = [];
    const verifier = verifierWith(async () => {
      throw new Error('network');
    }, rejections);
    assert.equal(await verifier.verify('token', '203.0.113.10'), false);
    assert.equal(rejections[0]?.reason, 'timeout');
  });

  it('rejects an empty token without a network call', async () => {
    const verifier = verifierWith(jsonResponse({ success: true }));
    assert.equal(await verifier.verify('', '203.0.113.10'), false);
  });
});
