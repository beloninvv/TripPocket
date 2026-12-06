import proxyaddr from '@fastify/proxy-addr';
import ipaddr from 'ipaddr.js';

export function normalizeIp(raw: string): string | null {
  try {
    const parsed = ipaddr.parse(raw);
    if (parsed.kind() === 'ipv6') {
      const v6 = parsed as ipaddr.IPv6;
      if (v6.isIPv4MappedAddress()) return v6.toIPv4Address().toString();
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Buckets IPv6 clients by subnet so a single host cannot rotate through
 * addresses inside its /64 to evade an in-memory per-client limit. IPv4 and
 * IPv4-mapped addresses are keyed individually. Malformed values return null
 * so the caller can use a single explicit fallback key.
 */
export function normalizeIpKey(raw: string, ipv6SubnetBits = 64): string | null {
  const normalized = normalizeIp(raw);
  if (!normalized) return null;

  const parsed = ipaddr.parse(normalized);
  if (parsed.kind() !== 'ipv6') return normalized;

  const bits = Math.min(128, Math.max(1, ipv6SubnetBits));
  const bytes = (parsed as ipaddr.IPv6).toByteArray();
  const fullBytes = Math.floor(bits / 8);
  const remainingBits = bits % 8;

  // Zero full bytes after the prefix, then mask the partially covered byte.
  const firstFullByte = fullBytes + (remainingBits > 0 ? 1 : 0);
  for (let index = firstFullByte; index < bytes.length; index += 1) {
    bytes[index] = 0;
  }
  if (remainingBits > 0 && fullBytes < bytes.length) {
    bytes[fullBytes] = (bytes[fullBytes] ?? 0) & ((0xff << (8 - remainingBits)) & 0xff);
  }

  return `${ipaddr.fromByteArray(bytes).toString()}/${bits}`;
}

export function createTrustedProxyMatcher(cidrs: string[]): (address: string) => boolean {
  if (cidrs.length === 0) return () => false;
  const compiled = proxyaddr.compile(cidrs);
  return (address: string) => {
    try {
      const normalized = normalizeIp(address);
      return normalized !== null && compiled(normalized, 0);
    } catch {
      return false;
    }
  };
}
