import path from 'node:path';
import { isIP } from 'node:net';
import { phoneDatabaseName } from '../../server/tests/helpers/test-database';

export { PHONE_DATABASE, PASSKEY_DATABASE } from '../../server/tests/helpers/test-database';
export const PHONE_EMAIL = 'iphone@trippocket.test';

// Only an actual Bonjour computer label is valid in a local test certificate.
export function bonjourName(label: string): string {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) {
    throw new Error('Invalid Bonjour computer name');
  }
  return label.toLowerCase() + '.local';
}

export function isPrivateIPv4(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168);
}

function ipv4Number(ip: string): number {
  return ip.split('.').reduce((result, part) => (result << 8) | Number(part), 0);
}

export function isOnLan(remote: string | undefined, host: string, netmask: string): boolean {
  const ip = remote?.replace(/^::ffff:/, '') ?? '';
  if (!isPrivateIPv4(ip) || !isPrivateIPv4(host) || isIP(netmask) !== 4) return false;
  const mask = ipv4Number(netmask);
  return (ipv4Number(ip) & mask) === (ipv4Number(host) & mask);
}

export function phoneDatabaseUrl(raw: string | undefined, bonjour = false): string {
  if (!raw) throw new Error('Missing local server database URL');
  const url = new URL(raw);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error('Phone tests require a loopback PostgreSQL URL');
  }
  url.pathname = '/' + phoneDatabaseName(bonjour);
  url.search = '';
  url.hash = '';
  return url.toString();
}

// null means the path must not be served, even via the SPA fallback.
export function staticPath(root: string, rawUrl: string): string | null {
  let pathname: string;
  try { pathname = decodeURIComponent(rawUrl.split('?')[0]!); }
  catch { return null; }
  if (!pathname.startsWith('/') || /[\\\0]/.test(pathname) ||
      pathname.split('/').some((part) => part.startsWith('.'))) return null;
  if (pathname === '/login' || pathname === '/login/') pathname = '/login/index.html';
  if (pathname === '/') pathname = '/index.html';
  const result = path.resolve(root, `.${pathname}`);
  return result.startsWith(`${path.resolve(root)}${path.sep}`) ? result : null;
}
