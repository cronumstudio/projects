/**
 * A task's row, as in every module : a finger across it takes it to
 * the trash or ticks it, as its round check and its detail's "…" do, by the person's role in the
 * task's own project. «Next» shows every project at once and has no open one: the view's rule
 * (canEdit) left its rows with nothing to do, their round checks disabled. The store with the API
 * answered here; what the rows draw is read on the code by the smoke test (views.js needs a page).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryLocal } from '../public/suite/local.js';

const inert = () => ({
  append() {}, remove() {}, setAttribute() {}, addEventListener() {}, appendChild() {},
  style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
});
globalThis.document = { querySelector: () => null, createElement: inert, createTextNode: inert, body: inert() };

const copy = await import('../public/js/copy.js');
copy.useLocal(memoryLocal());

const PROJECTS = [
  { id: 1, name: 'Mine', status: 'active', my_role: 'owner', is_mine: true, owner_id: 1, members: [] },
  { id: 2, name: 'Shared with me', status: 'active', my_role: 'member', is_mine: false, owner_id: 7, members: [] },
  { id: 3, name: 'Only to read', status: 'active', my_role: 'viewer', is_mine: false, owner_id: 7, members: [] },
];
const task = (id, projectId, extra = {}) => ({
  id, project_id: projectId, parent_id: null, title: `Task ${id}`, status: 'todo', has_children: false, created_by: 1, ...extra,
});
const NEXT = [task(11, 1), task(21, 2), task(22, 2, { created_by: 7 }), task(31, 3)];

const calls = [];
globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
  const where = String(url);
  calls.push(`${method} ${where}${body ? ` ${body}` : ''}`);
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (method === 'GET' && where === '/api/bootstrap') return json(200, { user: { id: 1 }, users: [], projects: PROJECTS, offers: [] });
  if (method === 'GET' && where.startsWith('/api/next')) return json(200, { groups: [{ key: 'today', tasks: NEXT.map((t) => ({ ...t })) }] });
  if (method === 'PATCH' && /^\/api\/tasks\/\d+$/.test(where)) return json(200, { ok: true });
  return json(404, { error: 'not_found' });
};

const store = await import('../public/js/store.js');
const sync = await import('../public/js/sync.js');
const { state } = store;
sync.openSync({ onCreated: store.adoptId, onCount: () => {}, onOffline: () => {} });

/** «Next» open, read from the server as the app reads it. */
async function next() {
  Object.assign(state, { view: { kind: 'next' }, project: null, tasks: [], groups: [], archived: [] });
  await store.loadWorkspace();
  await store.loadView({ quiet: true });
  calls.length = 0;
}
const row = (id) => store.taskById(id);

test('In «Next» each row is acted on by the role in its own project, not by the view’s', async () => {
  await next();
  assert.equal(store.canEdit(), false, 'the view has no project of its own: this is why its rows did nothing');
  assert.equal(store.mayEditTask(row(11)), true, 'one of my own projects');
  assert.equal(store.mayEditTask(row(21)), true, 'a project shared with me to edit');
  assert.equal(store.mayEditTask(row(31)), false, 'a project I only read: no tick, no trash');
});

test('…and to the trash only what is theirs to throw away, as the server answers (not_yours)', async () => {
  await next();
  assert.equal(store.mayDiscardTask(row(11)), true, 'anything in my own project');
  assert.equal(store.mayDiscardTask(row(21)), true, 'what I made in someone else’s');
  assert.equal(store.mayDiscardTask(row(22)), false, 'what someone else made there');
});

test('In a project, a row follows the project open, as before', async () => {
  await next();
  Object.assign(state, {
    view: { kind: 'project', id: 3 }, project: PROJECTS[2], tasks: [task(31, 3)], groups: [],
  });
  assert.equal(store.canEdit(), false);
  assert.equal(store.mayEditTask(state.tasks[0]), false, 'a viewer’s row has nothing either way');
  // A task the app knows no project of (made offline, say) goes by the view's rule.
  assert.equal(store.mayEditTask({ id: 'tmp-1', project_id: 'tmp-9' }), false);
  state.project = PROJECTS[0];
  state.view = { kind: 'project', id: 1 };
  assert.equal(store.mayEditTask({ id: 'tmp-1', project_id: 'tmp-9' }), true);
});

test('Ticked from «Next» (the swipe to the right, or its round check): done, and to do again', async () => {
  await next();
  await store.toggleTaskDone(21);
  assert.ok(calls.includes('PATCH /api/tasks/21 {"status":"done"}'), calls.join('\n'));
  calls.length = 0;
  row(21).status = 'done';
  await store.toggleTaskDone(21);
  assert.ok(calls.includes('PATCH /api/tasks/21 {"status":"todo"}'), calls.join('\n'));
});

test('The swipe names the status its tick leaves the task in, whatever it was: Hecha, and Pendiente again', async () => {
  for (const status of ['todo', 'doing', 'waiting', 'done']) {
    await next();
    row(11).status = status;
    // What the swipe to the right says (views.js swipeTask: statusLabel(toggledStatus(task))).
    const said = store.toggledStatus(row(11));
    assert.equal(said, status === 'done' ? 'todo' : 'done', status);
    await store.toggleTaskDone(11);
    assert.deepEqual(calls.filter((call) => call.startsWith('PATCH')), [`PATCH /api/tasks/11 {"status":"${said}"}`], `from ${status}`);
  }
});
