import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Env } from '../config/env.js';
import { createTrustedProxyMatcher, normalizeIp } from '../lib/ip.js';

const FORWARDED_HEADERS = [
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'cf-connecting-ip',
  'true-client-ip',
  'x-client-ip',
] as const;

/**
 * Explicit trusted-proxy policy:
 *   * Fastify's trustProxy is configured with the same CIDR allowlist.
 *   * For an untrusted peer, all forwarded headers are removed before any
 *     application or Better Auth code reads them.
 *   * For every request, x-real-ip is overwritten with Fastify's resolved
 *     request.ip, which is derived from the socket unless the peer is trusted.
 *
 * X-Forwarded-For is never taken at face value from an arbitrary client.
 */
export function installClientIpPolicy(app: FastifyInstance, env: Env): void {
  const isTrustedProxy = createTrustedProxyMatcher(env.trustedProxyCidrs);

  app.addHook('onRequest', async (request) => {
    const remoteAddress = request.socket.remoteAddress ?? '';
    if (!isTrustedProxy(remoteAddress)) {
      for (const header of FORWARDED_HEADERS) {
        delete request.headers[header];
      }
    }
    request.headers['x-real-ip'] = resolveClientIp(request);
  });
}

export function resolveClientIp(request: FastifyRequest): string {
  const normalized = normalizeIp(request.ip);
  if (normalized) return normalized;
  const remote = request.socket.remoteAddress ? normalizeIp(request.socket.remoteAddress) : null;
  return remote ?? 'unknown';
}
