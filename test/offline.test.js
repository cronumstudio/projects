/**
 * Projects without a signal (0.82.0): what is made offline is drawn on the device, kept in its copy
 * and sent when the signal comes back, once, with what was done to it afterwards pointing at the
 * id the server gave it. The model (offline-model.js) on its own, then the store and the queue
 * (store.js, sync.js) with the network answered here and the device in memory; no browser runs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryLocal } from '../public/suite/local.js';

const inert = () => ({
  append() {}, remove() {}, setAttribute() {}, addEventListener() {}, appendChild() {},
  style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
});
globalThis.document ??= { querySelector: () => null, createElement: inert, createTextNode: inert, body: inert() };

/* ---------------------------------- model --------------------------------- */

const model = await import('../public/js/offline-model.js');

const project = () => ({
  project: { id: 1, my_role: 'owner' },
  tasks: [
    { id: 10, parent_id: null, title: 'Phase', sort_order: 0, start_date: '2026-11-02', end_date: '2026-11-06', status: 'todo', progress: 0 },
    { id: 11, parent_id: 10, title: 'Part', sort_order: 0, start_date: '2026-11-02', end_date: '2026-11-06', status: 'todo', progress: 0 },
    { id: 12, parent_id: null, title: 'Alone', sort_order: 1, start_date: null, end_date: null, status: 'todo', progress: 0 },
  ],
  dependencies: [{ id: 5, predecessor_id: 11, successor_id: 12 }],
});

test('A task made offline lands under its phase, in tree order, with its depth', () => {
  const view = model.newTask(project(), { id: 'tmp-a', data: { title: 'New part', parent_id: 10 } });
  assert.deepEqual(view.tasks.map((t) => t.id), [10, 11, 'tmp-a', 12]);
  const made = view.tasks.find((t) => t.id === 'tmp-a');
  assert.equal(made.depth, 1);
  assert.equal(made.pending, true);
  assert.equal(view.tasks[0].has_children, true);
  assert.equal(view.project.total, 3);
});

test('Moving, shifting and deleting offline keep the tree, the phase\'s span and the links whole', () => {
  let view = model.moveTask(project(), 12, { parent_id: 10, before_id: 11 });
  assert.deepEqual(view.tasks.map((t) => [t.id, t.depth]), [[10, 0], [12, 1], [11, 1]]);

  view = model.shiftTask(project(), 10, 7);
  assert.equal(view.tasks.find((t) => t.id === 11).start_date, '2026-11-09');
  assert.equal(view.tasks.find((t) => t.id === 10).end_date, '2026-11-13', 'the phase spans its parts');

  view = model.removeTask(project(), 10);
  assert.deepEqual(view.tasks.map((t) => t.id), [12], 'its parts go with it');
  assert.deepEqual(view.dependencies, [], 'and the links that touched them');
});

test('A phase whose parts are all done is done', () => {
  const view = model.changeTask(project(), 11, { status: 'done' });
  assert.equal(view.tasks.find((t) => t.id === 10).status, 'done');
  assert.equal(view.tasks.find((t) => t.id === 11).progress, 100);
});

test('Ids from the page and from the queue', () => {
  assert.equal(model.asId('12'), 12);
  assert.equal(model.asId('tmp-x'), 'tmp-x');
  assert.equal(model.sameId(12, '12'), true);
  assert.deepEqual(model.numericIds({ parent_id: '57', ids: ['3', 4], title: '12' }), { parent_id: 57, ids: [3, 4], title: '12' });
  assert.deepEqual(model.swapId({ a: ['tmp-x', 1], b: { parent_id: 'tmp-x' } }, 'tmp-x', 9), { a: [9, 1], b: { parent_id: 9 } });
});

/* ------------------------------ store and queue ---------------------------- */

const copy = await import('../public/js/copy.js');
const device = memoryLocal();
copy.useLocal(device);

let online = false;
const calls = [];
let nextId = 100;
globalThis.fetch = async (url, { method = 'GET', body, headers = {} } = {}) => {
  if (!online) throw new TypeError('Failed to fetch');
  const path = String(url);
  calls.push({ method, path, body: body ? JSON.parse(body) : null, key: headers['Idempotency-Key'] || null });
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (method === 'POST' && path === '/api/projects/1/tasks') return json(201, { id: nextId++ });
  if (method === 'PATCH') return json(200, { id: Number(path.split('/').pop()) });
  if (method === 'GET' && path === '/api/bootstrap') {
    return json(200, { user: { id: 1 }, users: [], projects: [{ id: 1, my_role: 'owner' }], offers: [] });
  }
  if (method === 'GET' && path === '/api/projects/1/tasks') return json(200, project());
  return json(404, { error: 'not_found' });
};

const store = await import('../public/js/store.js');
const sync = await import('../public/js/sync.js');
const { state } = store;
sync.openSync({
  onCreated: store.adoptId,
  onCount: (n) => { state.pending = n; },
  onOffline: (value) => { state.offline = value; },
});

test('Offline: a task made and then renamed is drawn and kept, and goes once with the signal', async () => {
  await copy.keepWorkspace({ user: { id: 1 }, users: [], projects: [{ id: 1, my_role: 'owner' }] });
  Object.assign(state, { user: { id: 1 }, view: { kind: 'project', id: 1 }, ...project(), groups: [] });
  state.project = project().project;
  sync.sawNoSignal();

  const made = await store.createTask(1, { title: 'Buy tiles', parent_id: 10 });
  assert.ok(sync.isTempId(made.id), 'a provisional id');
  assert.ok(state.tasks.some((t) => t.id === made.id), 'drawn at once');
  await store.updateTask(made.id, { title: 'Buy blue tiles' });
  assert.equal(state.tasks.find((t) => t.id === made.id).title, 'Buy blue tiles');
  assert.equal(state.pending, 2, 'two changes wait');
  assert.equal(calls.length, 0, 'nothing went');

  const kept = await copy.readView({ kind: 'project', id: 1 });
  assert.ok(kept.tasks.some((t) => t.id === made.id && t.title === 'Buy blue tiles'), 'the device keeps it');

  online = true;
  sync.syncReady();
  await sync.flush({ force: true });
  const writes = calls.filter((c) => c.method !== 'GET');
  assert.deepEqual(writes.map((c) => `${c.method} ${c.path}`), ['POST /api/projects/1/tasks', 'PATCH /api/tasks/100']);
  assert.equal(writes[0].body.parent_id, 10);
  assert.ok(writes.every((c) => c.key), 'each with its Idempotency-Key');
  assert.equal(state.pending, 0);
  assert.ok(!state.tasks.some((t) => sync.isTempId(t.id)), 'the provisional id is gone from the screen');
});

test('With a signal a change goes at once, and the caller gets the answer', async () => {
  calls.length = 0;
  const sent = await sync.write({ method: 'PATCH', path: '/api/tasks/11', body: { title: 'x' } });
  assert.deepEqual(sent, { answer: { id: 11 } });
  assert.equal(calls.length, 1);
});

test('With a signal a creation goes at once and adopts nothing: its provisional id was never drawn nor kept', async () => {
  calls.length = 0;
  const adopted = [];
  sync.openSync({ onCreated: (event) => adopted.push(event) });
  try {
    const sent = await sync.write({ method: 'POST', path: '/api/projects/1/tasks', body: { title: 'Now' }, tempId: 'tmp-now' });
    assert.ok(sent.answer.id >= 100);
    assert.deepEqual(adopted, [], 'no second drawing, no reading of the whole copy for it');
  } finally {
    sync.openSync({ onCreated: store.adoptId });
  }
});

test("A notice of another project leaves the open chart alone; one of its own, or of no project, reads it", () => {
  const change = (projectId) => ({ event: 'change', data: { type: 'change', project_id: projectId, by: 2 } });
  const view = { kind: 'project', id: 1 };
  assert.equal(store.touchesView(change(2), view), false, 'another project');
  assert.equal(store.touchesView(change(1), view), true, 'this one');
  assert.equal(store.touchesView(change('1'), view), true, 'its id as text');
  assert.equal(store.touchesView({ event: 'change', data: { type: 'project', project_id: null } }, view), true, 'no project named');
  assert.equal(store.touchesView(change(2), { kind: 'next' }), true, 'Next shows every project');
});

test('Someone else signing in on this device wipes the changes left unsent', async () => {
  online = false;
  sync.sawNoSignal();
  await sync.write({ method: 'PATCH', path: '/api/tasks/11', body: { title: 'not mine' } });
  assert.equal(await device.count('outbox'), 1);
  await copy.keepWorkspace({ user: { id: 2 }, users: [], projects: [] });
  assert.equal(await device.count('outbox'), 0);
  sync.closeSync();
});
