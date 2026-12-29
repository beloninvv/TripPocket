import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { runInNewContext } from 'node:vm';

const login = readFileSync(new URL('../../public/login/login.js', import.meta.url), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const config = () => Response.json({ challengeRequired: false });
const failed = () => { throw new TypeError('Fetch failed'); };
const stalled = () => new Promise(() => {});

// Exercise the standalone script, including its real submit handlers, without a browser or mail.
function openLogin(fetchImpl, onLine = true) {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      disabled: true, classList: { add() {}, remove() {} }, focus() {}, removeAttribute() {},
      addEventListener(name, handler) { this[name] = handler; },
    });
    return elements.get(id);
  }
  const calls = [];
  runInNewContext(login, {
    document: { documentElement: {}, querySelectorAll: () => [], getElementById: element, querySelector: element },
    window: {}, navigator: { onLine }, location: { search: '' },
    AbortController, Date, TypeError, URLSearchParams, setTimeout, clearTimeout,
    fetch: async (path, options) => {
      calls.push({ path, options });
      return fetchImpl(calls.length);
    },
  });
  return { calls, element };
}

it('recovers the login config once and never repeats either OTP submit', async () => {
  const { calls, element } = openLogin(n => n === 2 ? config() : failed());
  await settle();
  assert.equal(element('request-btn').disabled, false);
  assert.deepEqual(calls.map(c => c.path), ['/api/auth-config', '/api/auth-config']);
  assert.ok(calls.every(({ options }) => options.cache === 'no-store' && options.credentials === 'same-origin'));
  element('email').value = 'person@example.com';
  element('email-form').submit({ preventDefault() {} });
  await settle();
  element('code').value = '12345678';
  await element('code-form').submit({ preventDefault() {} });
  assert.deepEqual(calls.slice(2).map(c => [c.path, c.options.method]),
    [['/api/otp/request', 'POST'], ['/api/otp/verify', 'POST']]);
});

it('stops after one retry and leaves config errors, offline and cancellation final', async () => {
  for (const [fetchImpl, onLine, expected] of [
    [failed, true, 2], [failed, false, 1],
    [() => { throw new DOMException('Cancel', 'AbortError'); }, true, 1],
    [() => new Response('{'), true, 1], [() => Response.json({}), true, 1],
    ...[401, 403, 429, 503].map(status => [
      () => new Response(null, { status, headers: { 'Retry-After': '9' } }), true, 1,
    ]),
  ]) {
    const { calls, element } = openLogin(fetchImpl, onLine);
    await settle();
    assert.equal(calls.length, expected);
    assert.ok(element('email-error').textContent);
    assert.equal(element('request-btn').disabled, true);
  }
});

it('limits stalled login attempts to 15 seconds in total even when abort is ignored', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { calls, element } = openLogin(stalled);
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.signal.aborted, true);
  assert.equal(calls[1].options.signal.aborted, false);
  t.mock.timers.tick(10_000);
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.signal.aborted, true);
  assert.ok(element('email-error').textContent);
});
