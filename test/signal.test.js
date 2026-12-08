/**
 * Offline, Projects asks whether the server is back through the kit's one question (suite-core
 * web/signal.js): after 3 s, then twice as long, an HTTP error is an
 * answer, and once back what waits goes; taken off the page, nothing is asked any more.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { memoryLocal } from '../public/suite/local.js';

const inert = () => ({
  append() {}, remove() {}, setAttribute() {}, addEventListener() {}, appendChild() {},
  style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
});
globalThis.document ??= { querySelector: () => null, createElement: inert, createTextNode: inert, body: inert() };

const copy = await import('../public/js/copy.js');
copy.useLocal(memoryLocal());
const sync = await import('../public/js/sync.js');
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

test('offline: /version asked after 3 s, then twice as long; a 503 is a server that answers, and Projects is back', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const realFetch = globalThis.fetch;
  t.after(() => { mock.timers.reset(); globalThis.fetch = realFetch; sync.closeSync(); });
  const asked = [];
  let up = false;
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    if (!up) throw new TypeError('Failed to fetch');
    return { ok: false, status: 503, headers: new Headers(), json: async () => ({ error: 'unavailable' }), text: async () => '' };
  };
  const told = [];
  sync.openSync({ onOffline: (value) => told.push(value) });
  sync.sawNoSignal();
  assert.equal(sync.isOffline(), true);
  mock.timers.tick(2999);
  await settle();
  assert.deepEqual(asked, []);
  mock.timers.tick(1);
  await settle();
  assert.deepEqual(asked.filter((u) => u.endsWith('/version')), ['/version']);
  up = true;
  mock.timers.tick(6000);
  await settle();
  assert.equal(asked.filter((u) => u.endsWith('/version')).length, 2);
  assert.equal(sync.isOffline(), false);
  assert.deepEqual(told, [true, false]);
});

test('taken off the page: nothing scheduled is asked', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const realFetch = globalThis.fetch;
  t.after(() => { mock.timers.reset(); globalThis.fetch = realFetch; });
  let asked = 0;
  globalThis.fetch = async () => { asked += 1; throw new TypeError('Failed to fetch'); };
  sync.openSync({});
  sync.sawNoSignal();
  sync.closeSync();
  mock.timers.tick(60000);
  await settle();
  assert.equal(asked, 0);
});
