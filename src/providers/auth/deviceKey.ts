/** WebAuthn for the local privacy screen only. The API still authenticates by email. */
export type DeviceKey = {
  id: string;
  handle: string;
  spki: string;
  origin: string;
  owner: string;
  salt: string;
};

function requireValid(value: unknown): asserts value {
  if (!value) throw new Error('Invalid device verification');
}

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(value: string): Uint8Array<ArrayBuffer> {
  requireValid(typeof value === 'string' && value.length <= 2048 && /^[A-Za-z0-9_-]+$/.test(value));
  const raw = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  requireValid(encode(bytes) === value);
  return bytes;
}

export function usableHost({ protocol, hostname }: Pick<Location, 'protocol' | 'hostname'>): boolean {
  // localhost is a secure context for browser tests. IP addresses are not WebAuthn RP IDs.
  if (hostname === 'localhost') return protocol === 'http:' || protocol === 'https:';
  return protocol === 'https:' && hostname.includes('.') && !hostname.includes(':') &&
    !/^[0-9.]+$/.test(hostname) && !hostname.endsWith('.');
}

export async function deviceKeyAvailable(): Promise<boolean> {
  try {
    return window.isSecureContext && window.self === window.top && usableHost(location) &&
      typeof navigator.credentials?.create === 'function' && typeof navigator.credentials.get === 'function' &&
      typeof AuthenticatorAttestationResponse.prototype.getPublicKey === 'function' &&
      typeof AuthenticatorAttestationResponse.prototype.getPublicKeyAlgorithm === 'function' &&
      typeof AuthenticatorAttestationResponse.prototype.getAuthenticatorData === 'function' &&
      await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch { return false; }
}

function current(signal: AbortSignal) {
  requireValid(window.isSecureContext && window.self === window.top && usableHost(location) &&
    !signal.aborted && !document.hidden);
}

function randomBytes() {
  return crypto.getRandomValues(new Uint8Array(32));
}

function importKey(spki: ArrayBuffer) {
  return crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
}

async function checkResponse(
  credential: PublicKeyCredential, challenge: Uint8Array, auth: Uint8Array, type: 'create' | 'get'
) {
  requireValid(credential.type === 'public-key' && credential.authenticatorAttachment !== 'cross-platform');
  const id = new Uint8Array(credential.rawId);
  requireValid(id.length > 0 && id.length <= 1023 && credential.id === encode(id));
  const client = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(credential.response.clientDataJSON));
  requireValid(client.type === 'webauthn.' + type && client.challenge === encode(challenge) &&
    client.origin === location.origin && (client.crossOrigin === undefined || client.crossOrigin === false) &&
    client.topOrigin === undefined);
  const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(location.hostname)));
  requireValid(auth.length >= 37 && rpHash.every((b, i) => auth[i] === b));
  const flags = auth[32];
  // Require user presence AND verification. A backed-up key must be backup eligible.
  requireValid((flags & 0x05) === 0x05 && (!(flags & 0x10) || (flags & 0x08)));
  if (type === 'create') {
    requireValid((flags & 0x40) && auth.length > 55 + id.length &&
      ((auth[53] << 8) | auth[54]) === id.length && id.every((b, i) => auth[55 + i] === b));
  } else {
    requireValid(!(flags & 0x40));
  }
}

export async function createDeviceKey(owner: string, salt: string, signal: AbortSignal): Promise<DeviceKey> {
  current(signal);
  const challenge = randomBytes();
  const handle = randomBytes();
  // Do not put an email, account ID, PIN or wallet data in the system keychain.
  const name = 'TripPocket · ' + encode(handle).slice(0, 6);
  const credential = await navigator.credentials.create({
    signal,
    publicKey: {
      rp: { id: location.hostname, name: 'TripPocket' },
      user: { id: handle, name, displayName: name },
      challenge, pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: {
        authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred',
      },
      attestation: 'none', timeout: 60_000,
    },
  });
  requireValid(credential instanceof PublicKeyCredential);
  const response = credential.response as AuthenticatorAttestationResponse;
  await checkResponse(credential, challenge, new Uint8Array(response.getAuthenticatorData()), 'create');
  const spki = response.getPublicKey();
  requireValid(spki && response.getPublicKeyAlgorithm() === -7);
  await importKey(spki);
  current(signal);
  return { id: credential.id, handle: encode(handle), spki: encode(new Uint8Array(spki)),
    origin: location.origin, owner, salt };
}

// WebAuthn sends ASN.1 DER. Web Crypto expects fixed-width IEEE P1363 for ES256.
// Only the two positive, minimally encoded 32-byte-or-shorter integers are accepted.
function webCryptoSignature(signature: ArrayBuffer) {
  const input = new Uint8Array(signature);
  requireValid(input.length >= 8 && input.length <= 72 && input[0] === 0x30 && input[1] === input.length - 2);
  const output = new Uint8Array(64);
  let at = 2;
  for (const end of [32, 64]) {
    requireValid(input[at++] === 2);
    const size = input[at++];
    const next = at + size;
    requireValid(size > 0 && size <= 33 && next <= input.length && input[at] < 128);
    if (input[at] === 0) {
      requireValid(size > 1 && input[at + 1] >= 128);
      at++;
    }
    requireValid(next - at <= 32);
    output.set(input.subarray(at, next), end - (next - at));
    at = next;
  }
  requireValid(at === input.length);
  return output;
}

export async function verifyDeviceKey(key: DeviceKey, owner: string, salt: string, signal: AbortSignal) {
  current(signal);
  requireValid(key.owner === owner && key.salt === salt && key.origin === location.origin &&
    decode(key.handle).length === 32);
  const challenge = randomBytes();
  const credential = await navigator.credentials.get({
    signal,
    publicKey: {
      challenge, rpId: location.hostname, userVerification: 'required', timeout: 60_000,
      allowCredentials: [{ id: decode(key.id), type: 'public-key', transports: ['internal'] }],
    },
  });
  requireValid(credential instanceof PublicKeyCredential && credential.id === key.id);
  const response = credential.response as AuthenticatorAssertionResponse;
  requireValid(response.userHandle === null || encode(new Uint8Array(response.userHandle)) === key.handle);
  const auth = new Uint8Array(response.authenticatorData);
  await checkResponse(credential, challenge, auth, 'get');
  const signed = new Uint8Array(auth.length + 32);
  signed.set(auth);
  signed.set(new Uint8Array(await crypto.subtle.digest('SHA-256', response.clientDataJSON)), auth.length);
  const publicKey = await importKey(decode(key.spki).buffer);
  requireValid(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' },
    publicKey, webCryptoSignature(response.signature), signed));
  current(signal);
}
