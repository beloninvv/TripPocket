import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * Converts Fastify's Node headers into a Fetch Headers instance so Better Auth
 * can read cookies, origin, user agent and the resolved client address without
 * us copying individual values.
 */
export function toWebHeaders(request: FastifyRequest): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else {
      headers.set(name, String(value));
    }
  }
  return headers;
}

/**
 * Copies Set-Cookie headers without touching the session token. Fastify's
 * reply.header accepts an array for Set-Cookie and serializes each value
 * separately.
 */
export function applySetCookies(reply: FastifyReply, headers: Headers): void {
  const setCookies = headers.getSetCookie();
  if (setCookies.length === 0) return;

  const existing = reply.getHeader('set-cookie');
  const values = Array.isArray(existing)
    ? [...existing.map(String), ...setCookies]
    : existing === undefined
      ? setCookies
      : [String(existing), ...setCookies];

  reply.header('set-cookie', values);
}
