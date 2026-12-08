/**
 * The changes of a project's tasks drawn from their own answers: a link made or
 * taken out, a row moved or reordered answer with the project as reading it gives it (server/api.js,
 * projectView), so the view draws from that and its head with it —the conflicts a link leaves, and
 * the button to adjust the dates— with one request instead of two.
 * And the sidebar follows the open project: what its view reads, or a change answers, moves its
 * entry's progress and delays too, with no request more. A server from before,
 * which answers without the project, is read once as it was. Checked on the store with the API
 * answered here; no browser runs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const inert = () => ({
  append() {}, remove() {}, setAttribute() {}, addEventListener() {}, appendChild() {},
  style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
});
globalThis.document ??= { querySelector: () => null, createElement: inert, createTextNode: inert, body: inert() };

const tasks = () => [
  { id: 10, project_id: 1, parent_id: null, title: 'First', sort_order: 0, depth: 0 },
  { id: 11, project_id: 1, parent_id: null, title: 'Second', sort_order: 1, depth: 0 },
];
/** The project as the server reads it after a change: its figures say they are the new ones. */
const projectNow = (figures) => ({ id: 1, my_role: 'owner', name: 'House', progress: 40, conflict_count: 0, overdue_count: 0, ...figures });

/** Every request the store makes. */
const calls = [];
// Whether the server answers these changes with the project as well (since this change), or as before.
let withProject = true;
/** What the project is like on the server now. */
let figures = {};
globalThis.fetch = async (url, { method = 'GET' } = {}) => {
  const path = String(url);
  calls.push(`${method} ${path}`);
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  const view = () => ({ project: projectNow(figures), tasks: tasks(), dependencies: [{ id: 5, predecessor_id: 10, successor_id: 11 }] });
  if (method === 'GET' && path === '/api/projects/1/tasks') return json(200, view());
  if (method === 'POST' && path === '/api/projects/1/dependencies') {
    return json(201, withProject ? { dependency: { id: 5 }, ...view() } : { dependency: { id: 5 }, tasks: tasks(), dependencies: view().dependencies });
  }
  if (method === 'DELETE' && path === '/api/projects/1/dependencies/5') {
    return json(200, withProject ? { ok: true, ...view(), dependencies: [] } : { ok: true, tasks: tasks(), dependencies: [] });
  }
  if (method === 'POST' && (path === '/api/projects/1/reorder' || path === '/api/tasks/11/move')) {
    return json(200, withProject ? view() : { tasks: tasks() });
  }
  return json(404, { error: 'not_found' });
};

const store = await import('../public/js/store.js');
const sync = await import('../public/js/sync.js');
sync.openSync({});
sync.syncReady();
const { state, subscribe } = store;

/** Projects opened on its project 1, its sidebar entry with the figures of before. */
function openProject() {
  Object.assign(state, {
    user: { id: 1 }, view: { kind: 'project', id: 1 }, project: projectNow({ progress: 10 }),
    projects: [projectNow({ progress: 10 }), { id: 2, name: 'Shop', my_role: 'owner', progress: 0 }],
    archived: [], tasks: tasks(), dependencies: [], groups: [], detailId: null,
  });
  figures = {};
  withProject = true;
  calls.length = 0;
}

/** The zones asked to be drawn while `run` goes. */
async function zonesOf(run) {
  const zones = new Set();
  const stop = subscribe((dirty) => dirty.forEach((z) => zones.add(z)));
  try { await run(); } finally { stop(); }
  return zones;
}

test('A link made draws the project from its answer: its head counts the conflict, with no read more', async () => {
  openProject();
  figures = { conflict_count: 1 };
  await store.createDependency({ predecessor_id: 10, successor_id: 11, type: 'FS' });
  assert.deepEqual(calls, ['POST /api/projects/1/dependencies'], 'the POST and no GET');
  assert.equal(state.project.conflict_count, 1, 'the head shows the conflict, and the button to adjust the dates');
  assert.deepEqual(state.dependencies.map((d) => d.id), [5]);
});

test('…and taken out, the conflict leaves the head with it', async () => {
  openProject();
  state.project = projectNow({ conflict_count: 1 });
  state.dependencies = [{ id: 5, predecessor_id: 10, successor_id: 11, type: 'FS', lag_days: 0 }];
  figures = { conflict_count: 0 };
  await store.deleteDependency(5);
  assert.deepEqual(calls, ['DELETE /api/projects/1/dependencies/5']);
  assert.equal(state.project.conflict_count, 0);
  assert.deepEqual(state.dependencies, []);
});

test('A row moved, or moved with its arrows, is drawn from its answer: one request, not two', async () => {
  openProject();
  figures = { progress: 55 };
  await store.repositionTask(11, { parent_id: null, before_id: 10 });
  assert.deepEqual(calls, ['POST /api/tasks/11/move']);
  assert.equal(state.project.progress, 55);

  openProject();
  figures = { progress: 60 };
  await store.moveTaskBy(11, -1);
  assert.deepEqual(calls, ['POST /api/projects/1/reorder']);
  assert.equal(state.project.progress, 60);
});

test('A server that answers without the project is read once, and the head is the read\'s', async () => {
  for (const run of [
    () => store.createDependency({ predecessor_id: 10, successor_id: 11 }),
    () => store.repositionTask(11, { parent_id: null, before_id: 10 }),
    () => store.moveTaskBy(11, -1),
  ]) {
    openProject();
    withProject = false;
    figures = { conflict_count: 1 };
    await run();
    assert.equal(calls.length, 2, calls.join(' · '));
    assert.equal(calls[1], 'GET /api/projects/1/tasks');
    assert.equal(state.project.conflict_count, 1);
  }
  openProject();
  withProject = false;
  state.dependencies = [{ id: 5, predecessor_id: 10, successor_id: 11 }];
  await store.deleteDependency(5);
  assert.deepEqual(calls, ['DELETE /api/projects/1/dependencies/5', 'GET /api/projects/1/tasks']);
});

test('A link made for a project that isn\'t on screen (Undo after leaving it) draws nothing and reads nothing', async () => {
  openProject();
  state.view = { kind: 'next' };
  const before = state.tasks;
  await store.createDependency({ predecessor_id: 10, successor_id: 11 }, 1);
  assert.deepEqual(calls, ['POST /api/projects/1/dependencies']);
  assert.equal(state.tasks, before, 'the state of the view on screen stays as it was');
});

test('The sidebar follows the open project: a change\'s answer moves its entry, with no request more', async () => {
  openProject();
  figures = { progress: 70, overdue_count: 2 };
  const zones = await zonesOf(() => store.repositionTask(11, { parent_id: null, before_id: 10 }));
  assert.deepEqual(calls, ['POST /api/tasks/11/move'], 'no /api/bootstrap');
  assert.equal(state.projects[0].progress, 70);
  assert.equal(state.projects[0].overdue_count, 2);
  assert.equal(state.projects[1].name, 'Shop', 'the other entries stay as they were');
  assert.ok(zones.has('sidebar'), 'and the sidebar is drawn again');
});

test('…and so does reading its view (a teammate\'s change, coming back to the app)', async () => {
  openProject();
  figures = { progress: 80 };
  const zones = await zonesOf(() => store.loadView({ quiet: true }));
  assert.deepEqual(calls, ['GET /api/projects/1/tasks']);
  assert.equal(state.projects[0].progress, 80);
  assert.ok(zones.has('sidebar'));
});

test('…an archived one\'s entry in the fold as well, and one with a change still unsent keeps it', async () => {
  openProject();
  state.projects = [{ id: 2, name: 'Shop' }];
  state.archived = [projectNow({ progress: 10, status: 'archived' })];
  figures = { progress: 90, status: 'archived' };
  await store.loadView({ quiet: true });
  assert.equal(state.archived[0].progress, 90);

  openProject();
  // Renamed without a signal, still in the queue: the server's name isn't the one to show yet.
  state.projects = [{ ...projectNow({ progress: 10 }), name: 'Home', pending: true }];
  figures = { progress: 90 };
  const zones = await zonesOf(() => store.loadView({ quiet: true }));
  assert.equal(state.projects[0].name, 'Home');
  assert.equal(state.projects[0].pending, true);
  assert.equal(zones.has('sidebar'), false);
});
