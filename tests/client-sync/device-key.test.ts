import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { it, type TestContext } from 'node:test';
import {
  createDeviceKey, deviceKeyAvailable, usableHost, verifyDeviceKey,
} from '../../src/providers/auth/deviceKey';
import {
  changeDeviceKey, enablePin, hasDeviceKey, pinKey, unlockWithDeviceKey, verifyPin,
} from '../../src/providers/auth/devicePin';

const origin = 'https://app.example.test';
const owner = 'test-owner';
const pin = '0123';
const signal = () => new AbortController().signal;
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest();

// Synthetic platform for deterministic control tests. The browser suite also
// runs the real navigator.credentials API against Chrome's virtual CTAP2 device.
function platform(t: TestContext) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const id = randomBytes(32);
  const rp = new URL(origin);
  const page = { hidden: false };
  const fixture = {
    available: true, createFlags: 0x45, getFlags: 0x05, rp: rp.hostname, origin,
    handle: Buffer.alloc(0) as Buffer, wrongChallenge: false, crossOrigin: false,
    cancelled: false, incompleteSignature: false, beforeFinish: () => {},
    challenges: new Set<string>(),
  };
  class Credential {
    type = 'public-key';
    authenticatorAttachment = 'platform';
    id = id.toString('base64url');
    rawId = id;
    static async isUserVerifyingPlatformAuthenticatorAvailable() { return fixture.available; }
    constructor(public response: object) {}
  }
  function client(kind: 'create' | 'get', bytes: Uint8Array) {
    const challenge = Buffer.from(bytes).toString('base64url');
    assert.equal(bytes.length, 32);
    assert.ok(!fixture.challenges.has(challenge));
    fixture.challenges.add(challenge);
    return Buffer.from(JSON.stringify({
      type: 'webauthn.' + kind, challenge: fixture.wrongChallenge ? 'other' : challenge,
      origin: fixture.origin, crossOrigin: fixture.crossOrigin,
    }));
  }
  function auth(flags: number) {
    return Buffer.concat([sha256(fixture.rp), Buffer.from([flags]), Buffer.alloc(4)]);
  }
  class Attestation {
    constructor(public clientDataJSON: Buffer) {}
    getAuthenticatorData() {
      return Buffer.concat([auth(fixture.createFlags), Buffer.alloc(16), Buffer.from([0, id.length]), id, Buffer.of(0xa0)]);
    }
    getPublicKey() { return Uint8Array.from(spki).buffer; }
    getPublicKeyAlgorithm() { return -7; }
  }
  const credentials = {
    async create({ publicKey: options }: { publicKey: PublicKeyCredentialCreationOptions }) {
      assert.equal(options.rp.id, rp.hostname);
      assert.equal(options.authenticatorSelection?.userVerification, 'required');
      assert.equal(options.authenticatorSelection?.authenticatorAttachment, 'platform');
      assert.deepEqual(options.pubKeyCredParams, [{ type: 'public-key', alg: -7 }]);
      assert.match(options.user.name, /^TripPocket · [\w-]{6}$/);
      assert.equal(options.user.name, options.user.displayName);
      fixture.handle = Buffer.from(options.user.id as Uint8Array);
      assert.equal(fixture.handle.length, 32);
      if (fixture.cancelled) throw new DOMException('Cancelled', 'NotAllowedError');
      fixture.beforeFinish();
      return new Credential(new Attestation(client('create', options.challenge as Uint8Array)));
    },
    async get({ publicKey: options }: { publicKey: PublicKeyCredentialRequestOptions }) {
      assert.equal(options.rpId, rp.hostname);
      assert.equal(options.userVerification, 'required');
      assert.equal(options.allowCredentials?.length, 1);
      assert.deepEqual(Buffer.from(options.allowCredentials![0].id as Uint8Array), id);
      if (fixture.cancelled) throw new DOMException('Cancelled', 'NotAllowedError');
      const clientDataJSON = client('get', options.challenge as Uint8Array);
      const authenticatorData = auth(fixture.getFlags);
      const signed = Buffer.concat([authenticatorData, sha256(clientDataJSON)]);
      const signature = sign('sha256', signed, privateKey);
      fixture.beforeFinish();
      return new Credential({
        clientDataJSON, authenticatorData, userHandle: fixture.handle,
        signature: fixture.incompleteSignature ? signature.subarray(0, -1) : signature,
      });
    },
  };
  const globals = {
    location: rp, document: page, navigator: { credentials },
    window: { self: page, top: page, isSecureContext: true },
    PublicKeyCredential: Credential, AuthenticatorAttestationResponse: Attestation,
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return fixture;
}

function storage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

async function setup(t: TestContext) {
  const fixture = platform(t);
  const db = storage();
  await enablePin(db, owner, pin);
  const controller = new AbortController();
  const enroll = await changeDeviceKey(db, owner, pin, 'enroll', controller.signal);
  assert.ok(typeof enroll === 'function');
  return { db, fixture, enroll, controller };
}

it('offers a key only on a trusted hostname with a verifying platform authenticator', async t => {
  assert.equal(await deviceKeyAvailable(), false);
  for (const url of ['http://app.example.test', 'https://192.168.1.1:8443', 'https://[::1]', 'http://127.0.0.1']) {
    assert.equal(usableHost(new URL(url)), false);
  }
  assert.equal(usableHost(new URL('http://localhost:8787')), true);
  const device = platform(t);
  assert.equal(await deviceKeyAvailable(), true);
  device.available = false;
  assert.equal(await deviceKeyAvailable(), false);
});

it('requires PIN authorization to add and remove a key, and keeps PIN usable after disconnect', async t => {
  const db = storage();
  platform(t);
  assert.equal(await changeDeviceKey(db, owner, pin, 'enroll', signal()), 'changed');
  await enablePin(db, owner, pin);
  assert.equal(await changeDeviceKey(db, owner, '1111', 'enroll', signal()), 'wrong');
  const enroll = await changeDeviceKey(db, owner, pin, 'enroll', signal());
  assert.ok(typeof enroll === 'function');
  assert.equal(hasDeviceKey(db, owner), false);
  await enroll(signal());
  assert.equal(await unlockWithDeviceKey(db, owner, signal()), 'ok');
  assert.equal(await unlockWithDeviceKey(db, owner, signal()), 'ok');
  assert.equal(await changeDeviceKey(db, owner, '1111', 'revoke', signal()), 'wrong');
  assert.equal(hasDeviceKey(db, owner), true);
  assert.equal(await changeDeviceKey(db, owner, pin, 'revoke', signal()), 'ok');
  assert.equal(await unlockWithDeviceKey(db, owner, signal()), 'changed');
  assert.equal(await verifyPin(db, owner, pin), 'ok');
});

it('requires verified registration, matching origin and fresh user interaction', async t => {
  const { db, enroll, fixture, controller } = await setup(t);
  fixture.createFlags = 0x41;
  await assert.rejects(enroll(signal()));
  fixture.createFlags = 0x45;
  fixture.origin = 'https://other.example.test';
  await assert.rejects(enroll(signal()));
  fixture.origin = origin;
  fixture.cancelled = true;
  await assert.rejects(enroll(signal()), { name: 'NotAllowedError' });
  fixture.cancelled = false;
  controller.abort();
  await assert.rejects(enroll(signal()));
  assert.equal(hasDeviceKey(db, owner), false);
  assert.equal(await verifyPin(db, owner, pin), 'ok');
});

it('never accepts a different wallet, PIN binding, site or provider user handle', async t => {
  const device = platform(t);
  const key = await createDeviceKey(owner, 'binding', signal());
  await assert.rejects(verifyDeviceKey(key, 'other-owner', 'binding', signal()));
  await assert.rejects(verifyDeviceKey(key, owner, 'different', signal()));
  await assert.rejects(verifyDeviceKey({ ...key, origin: 'https://other.example.test' }, owner, 'binding', signal()));
  assert.equal(device.challenges.size, 1);
  device.handle = randomBytes(32);
  await assert.rejects(verifyDeviceKey(key, owner, 'binding', signal()));
});

it('checks the asserted RP, origin, context, challenge, presence and verification flags', async t => {
  const device = platform(t);
  const key = await createDeviceKey(owner, 'binding', signal());
  const verify = () => verifyDeviceKey(key, owner, 'binding', signal());
  device.rp = 'other.example.test';
  await assert.rejects(verify());
  device.rp = new URL(origin).hostname;
  device.origin = 'https://app.example.test:8443';
  await assert.rejects(verify());
  device.origin = origin;
  device.crossOrigin = true;
  await assert.rejects(verify());
  device.crossOrigin = false;
  device.wrongChallenge = true;
  await assert.rejects(verify());
  device.wrongChallenge = false;
  for (const flags of [0x01, 0x04, 0x15, 0x45]) {
    device.getFlags = flags;
    await assert.rejects(verify());
  }
  device.getFlags = 0x1d;
  await verify();
});

it('requires a valid signature from the registered public key and supports PIN after cancellation', async t => {
  const { db, enroll, fixture } = await setup(t);
  await enroll(signal());
  const unlock = () => unlockWithDeviceKey(db, owner, signal());
  fixture.cancelled = true;
  await assert.rejects(unlock(), { name: 'NotAllowedError' });
  fixture.cancelled = false;
  fixture.incompleteSignature = true;
  await assert.rejects(unlock());
  fixture.incompleteSignature = false;
  const item = JSON.parse(db.getItem(pinKey(owner))!);
  item.deviceKey.spki = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
    .export({ type: 'spki', format: 'der' }).toString('base64url');
  db.setItem(pinKey(owner), JSON.stringify(item));
  await assert.rejects(unlock());
  assert.equal(await verifyPin(db, owner, pin), 'ok');
});

it('does not save a late key or grant a late unlock after hiding the screen or resetting the PIN', async t => {
  const { db, enroll, fixture } = await setup(t);
  const request = new AbortController();
  fixture.beforeFinish = () => request.abort();
  await assert.rejects(enroll(request.signal));
  assert.equal(hasDeviceKey(db, owner), false);
  fixture.beforeFinish = () => {};
  await enroll(signal());
  const unlock = new AbortController();
  fixture.beforeFinish = () => unlock.abort();
  await assert.rejects(unlockWithDeviceKey(db, owner, unlock.signal));
  fixture.beforeFinish = () => db.removeItem(pinKey(owner));
  assert.equal(await unlockWithDeviceKey(db, owner, signal()), 'changed');
  assert.equal(hasDeviceKey(db, owner), false);
  await enablePin(db, owner, pin);
  fixture.beforeFinish = () => {};
  await assert.rejects(enroll(signal()), /Local lock changed/);
  assert.equal(hasDeviceKey(db, owner), false);
});

it('honours the local wait period and removes the key with the PIN', async t => {
  const { db, enroll, fixture } = await setup(t);
  await enroll(signal());
  const before = db.getItem(pinKey(owner))!;
  db.setItem(pinKey(owner), JSON.stringify({ ...JSON.parse(before), blockedUntil: Date.now() + 30_000 }));
  assert.equal(await unlockWithDeviceKey(db, owner, signal()), 'blocked');
  assert.equal(fixture.challenges.size, 1);
  db.setItem(pinKey(owner), before);
  assert.equal(await verifyPin(db, owner, pin, true), 'ok');
  assert.equal(hasDeviceKey(db, owner), false);
  assert.equal(await unlockWithDeviceKey(db, owner, signal()), 'changed');
});

it('discards pending PIN changes and enrollment when the settings screen is left', async t => {
  const { db, enroll, controller } = await setup(t);
  controller.abort();
  await assert.rejects(enroll(signal()));
  const stop = new AbortController();
  const disable = verifyPin(db, owner, pin, true, Date.now, stop.signal);
  const enable = assert.rejects(enablePin(db, 'second', pin, stop.signal), /Local lock changed/);
  stop.abort();
  assert.equal(await disable, 'changed');
  await enable;
  assert.ok(db.getItem(pinKey(owner)));
  assert.equal(db.getItem(pinKey('second')), null);
});
