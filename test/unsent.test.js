/**
 * Changes that wait while there is a signal, and the start with changes still queued. A server
 * in trouble (a 5xx) or busy
 * doesn't refuse a change: the kit's queue keeps it, as without a signal. That used to pass without
 * a word, the change drawn as made; now it is counted (sync.js unsentCount, onUnsent, which the
 * banner says with Retry) and tried again by itself. And a start, or the signal coming back, with
 * changes queued sends them before any view is read: read first, the server's version, without
 * them, was drawn over them, and kept over the device's copy, until the queue went. Checked on the
 * store and the queue with the network answered here and the device in memory; no browser runs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryLocal } from '../public/suite/local.js';

const inert = () => ({
  append() {}, remove() {}, setAttribute() {}, addEventListener() {}, appendChild() {},
  style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
});
globalThis.document ??= { querySelector: () => null, createElement: inert, createTextNode: inert, body: inert() };

/** The server's side: the task's title as it keeps it, and whether it is in trouble. */
const server = { title: 'Server', trouble: false };
let online = true;
const calls = [];
/** Requests whose answer waits to be let go (a slow link), by `METHOD path`. */
const held = new Map();
globalThis.fetch = (url, { method = 'GET', body } = {}) => {
  if (!online) return Promise.reject(new TypeError('Failed to fetch'));
  const path = String(url);
  const said = `${method} ${path}`;
  calls.push(said);
  const json = (status, data) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => data });
  const answer = () => {
    if (path === '/version') return json(200, { version: 'x' });
    if (path === '/api/bootstrap') return json(200, { user: { id: 1 }, users: [], projects: [{ id: 1, my_role: 'owner' }], offers: [] });
    if (said === 'GET /api/projects/1/tasks') {
      return json(200, { project: { id: 1, my_role: 'owner' }, tasks: [{ id: 11, project_id: 1, parent_id: null, title: server.title }], dependencies: [] });
    }
    if (method === 'PATCH' && path === '/api/tasks/11') {
      if (server.trouble) return json(503, { error: 'unavailable' });
      server.title = JSON.parse(body).title ?? server.title;
      return json(200, { id: 11, title: server.title });
    }
    return json(404, { error: 'not_found' });
  };
  if (held.has(said)) return new Promise((resolve) => held.get(said).push(() => resolve(answer())));
  return Promise.resolve(answer());
};
const hold = (said) => held.set(said, []);
const letGo = (said) => { const waiting = held.get(said) || []; held.delete(said); waiting.forEach((go) => go()); };
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };

const copy = await import('../public/js/copy.js');
const device = memoryLocal();
copy.useLocal(device);
const store = await import('../public/js/store.js');
const sync = await import('../public/js/sync.js');
const { state } = store;

const seen = { unsent: [], sent: [] };
/** Projects put on the page, as a mount does: the queue with its handlers, not ready yet. */
function mount() {
  sync.closeSync();
  sync.openSync({
    onCount: (n) => { state.pending = n; },
    onUnsent: (n) => { state.unsent = n; seen.unsent.push(n); },
    onOffline: (value) => { state.offline = value; },
    onCreated: store.adoptId,
    onSent: (report) => seen.sent.push(report),
  });
}

/** Project 1 on screen, with its one task as the server has it now. */
function onProject() {
  Object.assign(state, {
    user: { id: 1 }, view: { kind: 'project', id: 1 }, project: { id: 1, my_role: 'owner' },
    tasks: [{ id: 11, project_id: 1, parent_id: null, title: server.title }], dependencies: [], groups: [], projects: [{ id: 1, my_role: 'owner' }],
  });
  calls.length = 0;
  seen.unsent.length = 0;
  seen.sent.length = 0;
}

test('With a signal, a change the server in trouble doesn\'t take is said, not drawn as made in silence', async () => {
  online = true;
  server.trouble = true;
  mount();
  await copy.keepWorkspace({ user: { id: 1 }, users: [], projects: [{ id: 1, my_role: 'owner' }] });
  sync.syncReady();
  await settle();
  onProject();

  await store.updateTask(11, { title: 'Mine' });
  assert.ok(calls.includes('PATCH /api/tasks/11'), 'it was tried');
  assert.equal(sync.isOffline(), false, 'there is a signal: no offline banner');
  assert.equal(sync.unsentCount(), 1, 'one change waits for the server');
  assert.deepEqual(seen.unsent, [1], 'and the banner is told');
  assert.equal(state.tasks[0].title, 'Mine', 'drawn as the person made it, and kept on the device');
  assert.equal((await copy.readView({ kind: 'project', id: 1 })).tasks[0].title, 'Mine');

  // The banner's Retry, with the server back.
  server.trouble = false;
  await sync.flush({ force: true });
  assert.equal(server.title, 'Mine', 'sent');
  assert.equal(sync.unsentCount(), 0);
  assert.equal(seen.unsent.at(-1), 0, 'the banner goes');
  assert.deepEqual(seen.sent, [{ sent: 1, left: 0 }]);
});

test('…and it is tried again by itself, less often each time, while the server stays in trouble', async (t) => {
  online = true;
  server.title = 'Server';
  server.trouble = true;
  mount();
  sync.syncReady();
  await settle();
  onProject();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await store.updateTask(11, { title: 'Again' });
    assert.equal(sync.unsentCount(), 1);
    calls.length = 0;
    t.mock.timers.tick(30000);
    await settle();
    assert.deepEqual(calls, ['PATCH /api/tasks/11'], 'half a minute later, once');
    t.mock.timers.tick(30000);
    await settle();
    assert.deepEqual(calls, ['PATCH /api/tasks/11'], 'then it waits longer');
    server.trouble = false;
    t.mock.timers.tick(30000);
    await settle();
    assert.equal(server.title, 'Again', 'a minute after that it goes');
    assert.equal(sync.unsentCount(), 0);
  } finally {
    t.mock.timers.reset();
  }
});

test('A start with a change queued sends it before reading the view: it never vanishes from the screen', async () => {
  // Made without a signal, then the app closed: drawn and kept on the device, waiting in the queue.
  server.title = 'Server';
  server.trouble = false;
  mount();
  sync.syncReady();
  onProject();
  online = false;
  sync.sawNoSignal();
  await store.updateTask(11, { title: 'Offline' });
  assert.equal(sync.pendingCount(), 1);

  // The next start, with the signal back: drawn from the copy, then the server is asked.
  mount();
  online = true;
  sync.sawSignal();
  onProject();
  state.tasks = (await copy.readView({ kind: 'project', id: 1 })).tasks;
  hold('PATCH /api/tasks/11');
  await store.loadWorkspace();
  const reading = store.loadView({ quiet: true });
  await settle();
  assert.ok(calls.includes('PATCH /api/tasks/11'), 'the change is on its way');
  assert.ok(!calls.includes('GET /api/projects/1/tasks'), 'the view is not read before it has gone');
  assert.equal(state.tasks[0].title, 'Offline', 'what the device drew stays meanwhile');

  letGo('PATCH /api/tasks/11');
  await reading;
  assert.ok(calls.indexOf('GET /api/projects/1/tasks') > calls.indexOf('PATCH /api/tasks/11'));
  assert.equal(state.tasks[0].title, 'Offline', 'the server\'s version has it');
  assert.equal((await copy.readView({ kind: 'project', id: 1 })).tasks[0].title, 'Offline');
});

test('A change still waiting when the view is read stays in the device\'s copy', async () => {
  server.title = 'Server';
  mount();
  sync.syncReady();
  onProject();
  online = false;
  sync.sawNoSignal();
  await store.updateTask(11, { title: 'Stuck' });

  // Back, with the server in trouble: the view is read after the try, and drawn as the server has
  // it, but what this device keeps for an offline start keeps the change, which still waits.
  mount();
  online = true;
  sync.sawSignal();
  server.trouble = true;
  onProject();
  await store.loadWorkspace();
  await store.loadView({ quiet: true });
  assert.equal(sync.unsentCount(), 1, 'said by the banner');
  assert.equal(state.tasks[0].title, 'Server');
  assert.equal((await copy.readView({ kind: 'project', id: 1 })).tasks[0].title, 'Stuck', 'not written over');

  server.trouble = false;
  await sync.flush({ force: true });
  assert.equal(server.title, 'Stuck');
  sync.closeSync();
});
