/**
 * What Projects left queued goes while it isn't on screen.
 * Cronum Work mounts only the module on screen: changes made in Projects without a signal, then
 * left for another module, waited until Projects was opened again on that device. Now the shell's
 * call for a module not on screen (fresh.js refreshDevice) sends them first: through Projects' own
 * queue when it is mounted with its window put away, else only what the server takes cleanly,
 * only this person's, and only while the server says it is them. The network is answered here and
 * the device is in memory; no browser runs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryLocal } from '../public/suite/local.js';

const inert = () => ({
  append() {}, remove() {}, setAttribute() {}, addEventListener() {}, appendChild() {},
  style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
});
globalThis.document ??= { querySelector: () => null, createElement: inert, createTextNode: inert, body: inert() };
Object.defineProperty(globalThis, 'navigator', { configurable: true, get: () => ({ onLine: true }) });

/**
 * The server: who its session is, which changes it refuses (by path, with the status), whether it
 * is there, and how many changes it takes before the signal goes.
 */
const server = { me: 1, refuse: new Map(), there: true, writesLeft: Infinity };
const calls = [];
let nextId = 500;
globalThis.fetch = async (url, { method = 'GET', body, headers = {} } = {}) => {
  if (!server.there || (method !== 'GET' && server.writesLeft-- <= 0)) throw new TypeError('Failed to fetch');
  const path = String(url);
  calls.push({ method, path, body: body ? JSON.parse(body) : null, key: headers['Idempotency-Key'] || null });
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (server.refuse.has(path)) return json(server.refuse.get(path), { error: 'refused' });
  if (method === 'GET' && path === '/api/auth/me') return json(200, { user: { id: server.me } });
  if (method === 'POST' && path === '/api/projects/7/tasks') return json(201, { id: nextId++ });
  if (method === 'PATCH') return json(200, { id: Number(path.split('/').pop()) });
  if (method !== 'GET') return json(404, { error: 'not_found' });
  if (path === '/api/bootstrap') return json(200, { user: { id: 1 }, users: [], projects: [{ id: 7, name: 'Server' }], offers: [] });
  if (path.startsWith('/api/next')) return json(200, { groups: [] });
  if (path === '/api/projects/7/tasks') {
    return json(200, { project: { id: 7, name: 'Server', updated_at: 'now' }, tasks: [{ id: 71, title: 'Server' }], dependencies: [] });
  }
  return json(404, { error: 'not_found' });
};

const copy = await import('../public/js/copy.js');
const sync = await import('../public/js/sync.js');
const { refreshDevice } = await import('../public/js/fresh.js');

/** Each device's changes have ids of their own, as they would: `ids('a', 'b')` are this one's. */
let round = 0;
const ids = (...names) => names.map((name) => `${name}${round}`);

/**
 * A device of person 1, whose queue is `queuedBy`'s: a task made in project 7 without a signal
 * (drawn as tmp-a in its copy and in «Next»), task 71 ticked, and the new task renamed.
 */
async function device({ queuedBy = 1 } = {}) {
  round += 1;
  const [a, b, c] = ids('a', 'b', 'c');
  const local = memoryLocal();
  copy.useLocal(local);
  const made = { id: 'tmp-a', title: 'Tiles', parent_id: null, pending: true };
  await local.put('copy', 'workspace', { owner: 1, user: { id: 1 }, users: [], projects: [{ id: 7, name: 'Old' }] });
  await local.put('copy', 'next', { owner: 1, groups: [{ key: 'today', tasks: [made] }] });
  await local.put('copy', 'project:7', {
    owner: 1, id: 7, project: { id: 7, name: 'Old' }, tasks: [{ id: 71, title: 'Old' }, made], dependencies: [],
  });
  await local.put('copy', 'projects', { owner: 1, ids: [7] });
  if (queuedBy != null) await local.put('meta', 'queue-owner', queuedBy);
  await local.put('outbox', 'a', { id: a, method: 'POST', path: '/api/projects/7/tasks', body: { title: 'Tiles', parent_id: null }, tempId: 'tmp-a' });
  await local.put('outbox', 'b', { id: b, method: 'PATCH', path: '/api/tasks/71', body: { status: 'done' } });
  await local.put('outbox', 'c', { id: c, method: 'PATCH', path: '/api/tasks/tmp-a', body: { title: 'Blue tiles', parent_id: '71' } });
  calls.length = 0;
  nextId = 500;
  Object.assign(server, { me: 1, there: true, writesLeft: Infinity });
  server.refuse.clear();
  return local;
}

const writes = () => calls.filter((c) => c.method !== 'GET');

test('Off the page, what was left queued goes first, once each, then the copy is brought', async () => {
  const local = await device();
  await refreshDevice({ user: { id: 1 } });
  assert.deepEqual(calls.slice(0, 4).map((c) => `${c.method} ${c.path}`), [
    'GET /api/auth/me', 'POST /api/projects/7/tasks', 'PATCH /api/tasks/71', 'PATCH /api/tasks/500',
  ], 'the server is asked who is in, then the changes go in order, the rename to the real id');
  assert.deepEqual(writes().map((c) => c.key), ids('a', 'b', 'c'), 'each with its Idempotency-Key');
  assert.equal(writes()[2].body.parent_id, 71, 'an id as the number the server keeps');
  assert.equal(await local.count('outbox'), 0);
  assert.ok(calls.some((c) => c.path === '/api/bootstrap'), 'then the copy is brought');
  assert.equal((await local.get('copy', 'project:7')).tasks[0].title, 'Server', 'nothing held it any more');
});

test('A refusal or a conflict stops it: that change and the rest wait for Projects, and the refused one is not sent again', async () => {
  for (const status of [422, 409]) {
    const local = await device();
    server.refuse.set('/api/tasks/71', status);
    await refreshDevice({ user: { id: 1 } });
    assert.deepEqual(writes().map((c) => c.key), ids('a', 'b'), `${status}: nothing after it`);
    const left = (await local.entries('outbox')).map(([, op]) => op);
    assert.deepEqual(left.map((op) => op.id), ids('b', 'c'), `${status}: it and the rest stay`);
    assert.equal(left[1].path, '/api/tasks/500', 'what was done to the creation points at its real id');

    // The creation went: its real id in the copy, which stays as drawn while changes wait on it.
    const kept = await local.get('copy', 'project:7');
    assert.deepEqual(kept.tasks.map((t) => t.id), [71, 500]);
    assert.equal(kept.tasks[0].title, 'Old', 'held: the tick still waits');
    assert.equal((await local.get('copy', 'next')).groups[0].tasks[0].id, 500);

    calls.length = 0;
    await refreshDevice({ user: { id: 1 } });
    assert.deepEqual(writes(), [], `${status}: not sent again from here`);
    assert.equal(await local.count('outbox'), 2);
  }
});

test('The signal lost half way: the rest waits, not taken for a refusal, and goes when it is back', async () => {
  const local = await device();
  server.writesLeft = 1;
  await refreshDevice({ user: { id: 1 } });
  assert.equal(await local.count('outbox'), 2);
  assert.deepEqual((await local.get('copy', 'project:7')).tasks.map((t) => t.id), [71, 500], 'held, with the real id');

  server.writesLeft = Infinity;
  calls.length = 0;
  await refreshDevice({ user: { id: 1 } });
  assert.deepEqual(writes().map((c) => c.key), ids('b', 'c'));
  assert.equal(await local.count('outbox'), 0);

  // No signal at all: nothing goes, and the refresh says so as it always did.
  const other = await device();
  server.there = false;
  await assert.rejects(refreshDevice({ user: { id: 1 } }));
  assert.equal(await other.count('outbox'), 3);
});

test('Never another account\'s changes: a queue of someone else, of no one known, or a session that isn\'t this person', async () => {
  for (const [why, setup] of [
    ['queued by someone else', () => device({ queuedBy: 2 })],
    ['whose is not known', () => device({ queuedBy: null })],
    ['the server\'s session is someone else\'s', async () => { const local = await device(); server.me = 2; return local; }],
  ]) {
    const local = await setup();
    await refreshDevice({ user: { id: 1 } });
    assert.deepEqual(writes(), [], why);
    assert.equal(await local.count('outbox'), 3, `${why}: it stays`);
  }
});

test('Mounted with its window put away, its own queue sends, and its handlers hear it', async () => {
  const local = memoryLocal();
  copy.useLocal(local);
  Object.assign(server, { me: 1, there: true, writesLeft: Infinity });
  server.refuse.clear();
  const heard = { sent: [], created: [] };
  sync.openSync({ onSent: (report) => heard.sent.push(report), onCreated: (event) => heard.created.push(event) });
  try {
    await copy.keepWorkspace({ user: { id: 1 }, users: [], projects: [{ id: 7 }] });
    sync.syncReady();
    // Made without a signal, then left for another module: its queue waits for the signal.
    server.there = false;
    sync.sawNoSignal();
    await sync.write({ method: 'POST', path: '/api/projects/7/tasks', body: { title: 'Tiles' }, tempId: 'tmp-b' });
    await sync.write({ method: 'PATCH', path: '/api/tasks/tmp-b', body: { title: 'Blue tiles' } });
    assert.equal(await local.count('outbox'), 2);

    server.there = true;
    calls.length = 0;
    await refreshDevice({ user: { id: 1 } });
    assert.equal(await local.count('outbox'), 0);
    assert.ok(!calls.some((c) => c.path === '/api/auth/me'), 'its own queue, with its own rules');
    assert.deepEqual(heard.sent.map((r) => r.sent), [2]);
    assert.equal(heard.created[0].tempId, 'tmp-b');
  } finally {
    sync.closeSync();
  }
});
