// Exercise the one-time label migration without a network or operator credentials.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, '../../observability/kuma.cjs'), 'utf8');
const original = {
  api:'TripPocket · API', https:'TripPocket · HTTPS', postgres:'PostgreSQL',
  ubuntu:'Ubuntu и Docker', backup:'Резервная копия VM',
  pilot:'Пилот · API, PostgreSQL и Caddy', 'pilot-backup':'Пилот · копия в Яндексе и расписание',
};
const monitors = Object.entries(original).map(([key, name], id) => ({
  id, name, url: 'http://samples:9100/' + key, active: true, type: 'http', method: 'GET',
  parent: null, interval: 60, notificationIDList: {}, timeout: 8, maxretries: 1, retryInterval: 60,
}));

async function rename(list, failure = false) {
  let onReady, onList;
  const edited = [];
  const instance = { argv: ['node', '--pilot', '--rename-only'] };
  const socket = {
    timeout() { return this; }, close() {},
    on(_, fn) { onList = fn; }, once(_, fn) { onReady = fn; },
    emit(method, ...args) {
      const send = args.pop();
      if (method === 'getMonitorList') onList(list);
      else if (method === 'getMonitor') return send(null, { ok: true, monitor: { ...list[args[0]] } });
      else if (method === 'editMonitor') {
        const m = args[0];
        assert.deepEqual({ ...m, name: list[m.id].name }, list[m.id]);
        edited.push(m.id);
        list[m.id].name = m.name;
      } else if (method !== 'login') throw new Error('unexpected RPC ' + method);
      send(null, { ok: true });
    },
  };
  vm.runInNewContext(source, {
    process: instance, console: { log() {}, error() {} }, setTimeout, clearTimeout,
    require: key => key === 'fs' ? { readFileSync: () => 'x'.repeat(32) } : { io: () => socket },
  });
  await onReady();
  assert.equal(instance.exitCode, failure ? 1 : undefined);
  return edited;
}

(async () => {
  for (const change of [{name: 'Custom'}, {notificationIDList: {17: true}}, {active: false}]) {
    const copy = structuredClone(monitors);
    Object.assign(copy[0], change);
    assert.deepEqual(await rename(copy, true), []);
  }
  assert.deepEqual(await rename([], true), []);
  assert.deepEqual(await rename(monitors), [0,1,2,4,5,6]);
  assert.deepEqual(await rename(monitors), []);
  assert.match(monitors[5].name, /^Прод/);
  assert.match(monitors[1].name, /^Тест/);
  console.log('Kuma rename-only checks passed');
})().catch(err => { console.error(err); process.exitCode = 1; });
