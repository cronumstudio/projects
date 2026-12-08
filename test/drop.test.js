/**
 * Dropping a bar of the chart: what it costs. It used to draw the whole chart three times and read
 * the whole project twice —drawn at once with the new dates, read and drawn again when the server
 * answered, and read and drawn a third time when the live channel brought back the echo of that
 * same change—. Now the bar stays where it was dropped, the project is read and drawn once, and the
 * echo of the tab's own change is let go (store.js, ownEcho). And now the change's own answer
 * brings the project as reading it gives it (server/api.js, projectView), so the drop reads nothing
 * more: one request instead of two. A server from before that, which answers without it, is still
 * read once (the cases without `withProject`). Checked on the store with the API answered here; no
 * browser runs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

// The kit's toast, which a refused change shows, only needs somewhere to hang its note.
const inert = () => ({
  append() {}, remove() {}, setAttribute() {}, addEventListener() {}, appendChild() {},
  style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
});
globalThis.document ??= { querySelector: () => null, createElement: inert, createTextNode: inert, body: inert() };

/** Every request the store makes, and an answer for each. */
const calls = [];
let refuse = false;
// Whether the server answers a PATCH and a shift with the project as well (server/api.js since
// 0.81.0), or as before, without it.
let withProject = false;
/** The project as the server would answer it after the change: its figures say they are new. */
const view = () => ({ project: { id: 1, my_role: 'owner', progress: 42 }, tasks: tasks(), dependencies: [{ id: 5 }] });
globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
  const path = String(url);
  calls.push(`${method} ${path}`);
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (refuse && method !== 'GET') return json(400, { error: 'end_before_start' });
  if (method === 'GET' && path === '/api/projects/1/tasks') {
    return json(200, { project: { id: 1, my_role: 'owner' }, tasks: tasks(), dependencies: [] });
  }
  if (method === 'PATCH') return json(200, { ...tasks()[1], ...JSON.parse(body), ...(withProject ? view() : {}) });
  if (method === 'POST' && path.endsWith('/shift')) return json(200, withProject ? view() : { tasks: tasks() });
  return json(404, { error: 'not_found' });
};

const tasks = () => [
  { id: 10, project_id: 1, title: 'Phase', has_children: true, start_date: '2026-11-02', end_date: '2026-11-06' },
  { id: 11, project_id: 1, parent_id: 10, title: 'Part', start_date: '2026-11-02', end_date: '2026-11-06' },
];

const store = await import('../public/js/store.js');
// Changes go through the queue (sync.js): put on the page, with the person known, it sends at once.
const sync = await import('../public/js/sync.js');
sync.openSync({});
sync.syncReady();
const { state, subscribe, updateTask, shiftTask, ownEcho } = store;

/** How many times the main view (the chart) is asked to be drawn while `run` goes. */
async function drawsOf(run) {
  let draws = 0;
  const stop = subscribe((zones) => { if (zones.has('main')) draws++; });
  calls.length = 0;
  try { await run(); } finally { stop(); }
  return draws;
}

const echo = (by = null, project = 1) => ({ event: 'change', data: { type: 'change', project_id: project, by, ts: Date.now() } });

function openProject() {
  Object.assign(state, {
    user: { id: 1 }, view: { kind: 'project', id: 1 }, project: { id: 1, my_role: 'owner' },
    tasks: tasks(), dependencies: [], groups: [], detailId: null,
  });
  // Nothing left waiting from an earlier case.
  while (ownEcho(echo())) { /* drained */ }
}

test('Dropping a bar draws the chart once and reads the project once (a server that answers without it)', async () => {
  openProject();
  const draws = await drawsOf(() => updateTask(11, { start_date: '2026-11-09', end_date: '2026-11-13' }, { shown: true }));
  assert.equal(draws, 1);
  assert.deepEqual(calls, ['PATCH /api/tasks/11', 'GET /api/projects/1/tasks']);
});

test('…and the echo of that drop reloads nothing, once', async () => {
  openProject();
  await updateTask(11, { start_date: '2026-11-09', end_date: '2026-11-13' }, { shown: true });
  assert.equal(ownEcho(echo()), true, 'the first notice of the project is the echo');
  assert.equal(ownEcho(echo()), false, 'the next one is news');
});

test('Someone else\'s change is never taken for the echo', async () => {
  openProject();
  await updateTask(11, { end_date: '2026-11-20' }, { shown: true });
  assert.equal(ownEcho(echo(2)), false, 'by another person');
  assert.equal(ownEcho(echo(null, 7)), false, 'of another project');
  assert.equal(ownEcho({ event: 'change', data: { type: 'member', project_id: 1 } }), false, 'not a change of tasks');
  assert.equal(ownEcho(echo(1)), true, 'by this person, from here');
});

test('The echo is expected from the moment the change leaves: it may come before the answer', async () => {
  openProject();
  const saving = updateTask(11, { end_date: '2026-11-20' }, { shown: true });
  assert.equal(ownEcho(echo()), true);
  await saving;
  assert.equal(ownEcho(echo()), false);
});

test('A change the server refused expects no echo, and the chart goes back', async (t) => {
  openProject();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  refuse = true;
  try {
    const draws = await drawsOf(() => updateTask(11, { end_date: '2026-10-01' }, { shown: true }));
    assert.equal(draws, 1, 'drawn once, with the dates it had');
    assert.equal(state.tasks[1].end_date, '2026-11-06');
  } finally {
    refuse = false;
    t.mock.timers.reset();
  }
  assert.equal(ownEcho(echo()), false);
});

test('Dropping a phase shifts it, and draws and reads once too (a server that answers without it)', async () => {
  openProject();
  const draws = await drawsOf(() => shiftTask(10, 7));
  assert.equal(draws, 1);
  assert.deepEqual(calls, ['POST /api/tasks/10/shift', 'GET /api/projects/1/tasks']);
  assert.equal(ownEcho(echo(1)), true);
});

test('A change from the task\'s panel still shows at once (drawn before the answer, and after it)', async () => {
  openProject();
  const draws = await drawsOf(() => updateTask(11, { title: 'Renamed' }));
  assert.equal(draws, 2);
});

/** Runs `run` against a server whose answers bring the project. */
async function withNewServer(run) {
  withProject = true;
  try { return await run(); } finally { withProject = false; }
}

test('With the project in its answer, a drop reads nothing more: 0 GETs, and it is drawn once from the answer', async () => {
  openProject();
  const draws = await withNewServer(() => drawsOf(
    () => updateTask(11, { start_date: '2026-11-09', end_date: '2026-11-13' }, { shown: true })));
  assert.equal(draws, 1);
  assert.deepEqual(calls, ['PATCH /api/tasks/11'], 'the PATCH and no GET');
  assert.equal(state.project.progress, 42, 'the project\'s figures are the answer\'s');
  assert.deepEqual(state.dependencies, [{ id: 5 }]);
  assert.equal(ownEcho(echo()), true, 'its echo is still let go');
  assert.equal(ownEcho(echo()), false, '…once');
});

test('…and so does a phase\'s shift', async () => {
  openProject();
  const draws = await withNewServer(() => drawsOf(() => shiftTask(10, 7)));
  assert.equal(draws, 1);
  assert.deepEqual(calls, ['POST /api/tasks/10/shift']);
  assert.equal(state.project.progress, 42);
  assert.equal(ownEcho(echo(1)), true);
});

test('…and a change from the panel: drawn at once and with the answer, without reading again', async () => {
  openProject();
  const draws = await withNewServer(() => drawsOf(() => updateTask(11, { title: 'Renamed' })));
  assert.equal(draws, 2);
  assert.deepEqual(calls, ['PATCH /api/tasks/11']);
});

test('An answer for a project that is no longer the one open is not drawn: the view is read as before', async () => {
  openProject();
  state.view = { kind: 'project', id: 2 };
  await withNewServer(() => drawsOf(() => updateTask(11, { end_date: '2026-11-20' }, { shown: true })));
  assert.deepEqual(calls, ['PATCH /api/tasks/11', 'GET /api/projects/2/tasks']);
  // Project 2 isn't answered here: refused, nothing of project 1 stays drawn for it either.
  assert.notEqual(state.project?.progress, 42);
});
