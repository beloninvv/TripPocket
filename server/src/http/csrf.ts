import type { FastifyRequest } from 'fastify';
import { HttpError } from './errors.js';

export function isTrustedOrigin(origin: string | undefined, publicOrigin: string): boolean {
  return typeof origin === 'string' && origin.length > 0 && origin === publicOrigin;
}

/**
 * State-changing browser requests must come from the exact configured origin.
 * This applies to our custom routes, not only to Better Auth's handler.
 */
export function assertTrustedBrowserOrigin(request: FastifyRequest, publicOrigin: string): void {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;

  const origin = request.headers.origin;
  if (!isTrustedOrigin(origin, publicOrigin)) {
    throw new HttpError(403, 'FORBIDDEN_ORIGIN');
  }

  const fetchSite = request.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string' && fetchSite.toLowerCase() !== 'same-origin') {
    throw new HttpError(403, 'FORBIDDEN_ORIGIN');
  }
}
