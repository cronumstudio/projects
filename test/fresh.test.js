/**
 * The device's copy kept up to date while Projects is not on screen (fresh.js, 0.85.1): Cronum
 * Work's shell calls main.js refreshDevice() for a module it isn't showing. Only the copy of the
 * person signed in is written, only what it keeps, in its order and within the cap, never over
 * changes still waiting to be sent, and nothing without a signal. The network is answered here and
 * the device is in memory; no browser runs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { memoryLocal } from '../public/suite/local.js';

const inert = () => ({
  append() {}, remove() {}, setAttribute() {}, addEventListener() {}, appendChild() {},
  style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
});
globalThis.document ??= { querySelector: () => null, createElement: inert, createTextNode: inert, body: inert() };

let online = true;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true, get: () => ({ onLine: online }),
});

const calls = [];
/** Projects the server no longer gives this person. */
const goneIds = new Set();
globalThis.fetch = async (url, { method = 'GET' } = {}) => {
  const path = String(url);
  calls.push(path);
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (method !== 'GET') return json(405, { error: 'method' });
  if (path === '/api/bootstrap') {
    return json(200, { user: { id: 1, display_name: 'Ana' }, users: [], projects: [{ id: 7, name: 'Server' }], offers: [] });
  }
  if (path === '/api/next?days=7') return json(200, { groups: [{ key: 'today', tasks: [{ id: 1, title: 'Server' }] }] });
  if (path === '/api/overview') return json(200, { projects: [{ id: 7, name: 'Server' }] });
  const stats = /^\/api\/projects\/(\d+)\/stats$/.exec(path);
  if (stats) return json(200, { progress: 50, project: Number(stats[1]) });
  const tasks = /^\/api\/projects\/(\d+)\/tasks$/.exec(path);
  if (tasks) {
    const id = Number(tasks[1]);
    if (goneIds.has(id)) return json(404, { error: 'not_found' });
    return json(200, {
      project: { id, name: 'Server', updated_at: '2026-10-30 10:00:00' },
      tasks: [{ id: id * 10 + 1, title: 'Server' }],
      dependencies: [],
    });
  }
  return json(404, { error: 'not_found' });
};

const copy = await import('../public/js/copy.js');
const { refreshDevice, MAX_REQUESTS } = await import('../public/js/fresh.js');

/** A device whose copy is `owner`'s and keeps `ids` (the last opened first), with the dashboard of `statsOf`. */
async function device(owner, { ids = [7, 8, 9], statsOf = 8, overview = true } = {}) {
  const local = memoryLocal();
  copy.useLocal(local);
  const ana = { id: owner, display_name: 'Old' };
  await local.put('copy', 'workspace', { owner, user: ana, users: [], projects: [{ id: 7, name: 'Old' }] });
  await local.put('copy', 'next', { owner, groups: [] });
  if (overview) await local.put('copy', 'overview', { owner, projects: [] });
  for (const id of ids) {
    await local.put('copy', `project:${id}`, {
      owner, id, project: { id, name: 'Old' }, tasks: [{ id: id * 10 + 1, title: 'Old' }], dependencies: [],
    });
  }
  await local.put('copy', 'projects', { owner, ids });
  if (statsOf != null) await local.put('copy', 'stats', { owner, id: statsOf, key: `${statsOf}:old`, data: { progress: 0 } });
  calls.length = 0;
  online = true;
  return local;
}

const snapshot = async (local) => JSON.stringify(await local.entries('copy'));

test('main.js hands the shell refreshDevice', async () => {
  const main = await import('../public/js/main.js');
  assert.equal(main.refreshDevice, refreshDevice);
});

test('Someone else\'s copy, or none: nothing is asked nor written', async () => {
  const local = await device(2);
  const before = await snapshot(local);
  await refreshDevice({ user: { id: 1 } });
  await refreshDevice({ user: { id: 1 }, events: [{ event: 'change', data: { type: 'change', project_id: 7 } }] });
  assert.deepEqual(calls, []);
  assert.equal(await snapshot(local), before, 'the other person\'s copy stays whole');

  copy.useLocal(memoryLocal());
  await refreshDevice({ user: { id: 1 } });
  assert.deepEqual(calls, [], 'no copy: nothing either');
});

test('Without notices, everything the copy keeps is brought up to date, in its order', async () => {
  const local = await device(1);
  await refreshDevice({ user: { id: 1 } });
  assert.deepEqual(calls, [
    '/api/bootstrap', '/api/next?days=7', '/api/overview',
    '/api/projects/7/tasks', '/api/projects/8/tasks', '/api/projects/8/stats', '/api/projects/9/tasks',
  ]);
  assert.equal((await local.get('copy', 'workspace')).projects[0].name, 'Server');
  assert.equal((await local.get('copy', 'next')).groups[0].tasks[0].title, 'Server');
  assert.equal((await local.get('copy', 'overview')).projects[0].name, 'Server');
  for (const id of [7, 8, 9]) {
    const kept = await local.get('copy', `project:${id}`);
    assert.equal(kept.owner, 1);
    assert.equal(kept.tasks[0].title, 'Server', `project ${id}`);
  }
  assert.deepEqual((await local.get('copy', 'projects')).ids, [7, 8, 9], 'the order of the last opened stays');
  assert.deepEqual(await local.get('copy', 'stats'),
    { owner: 1, id: 8, key: `8:2026-10-30 10:00:00:${localToday()}`, data: { progress: 50, project: 8 } });
});

/** Today on this device, as YYYY-MM-DD: the day the person lives in, not UTC's. */
function localToday(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test('A dashboard\'s figures are kept for the day they were counted: the next day they are read again', () => {
  const project = { id: 8, updated_at: '2026-10-30 10:00:00' };
  assert.equal(copy.statsKey(project, '2026-11-02'), '8:2026-10-30 10:00:00:2026-11-02');
  assert.notEqual(copy.statsKey(project, '2026-11-03'), copy.statsKey(project, '2026-11-02'),
    'the same project, untouched, on another day: what is overdue and the burndown have moved');
  // The dashboard asks the server unless its figures are for this project, as it is, today.
  const code = readFileSync(new URL('../public/js/dashboard.js', import.meta.url), 'utf8');
  assert.match(code, /const key = statsKey\(project, today\(\)\);/);
  assert.match(code, /if \(cache\.key === key\) return;/);
});

test('A notice naming a project brings that project and the workspace, and the views of every project', async () => {
  const local = await device(1);
  await refreshDevice({ user: { id: 1 }, events: [{ event: 'change', id: '4', data: { type: 'change', project_id: 8 } }] });
  assert.deepEqual(calls, [
    '/api/bootstrap', '/api/next?days=7', '/api/overview', '/api/projects/8/tasks', '/api/projects/8/stats',
  ]);
  assert.equal((await local.get('copy', 'project:8')).tasks[0].title, 'Server');
  assert.equal((await local.get('copy', 'project:7')).tasks[0].title, 'Old', 'a project not named is not asked');
  assert.equal((await local.get('copy', 'workspace')).projects[0].name, 'Server');
});

test('Only notices of links: nothing to bring', async () => {
  await device(1);
  await refreshDevice({ user: { id: 1 }, events: [{ event: 'links', data: { task_id: 71 } }] });
  assert.deepEqual(calls, []);
});

test('Without a signal nothing is asked nor written', async () => {
  const local = await device(1);
  const before = await snapshot(local);
  online = false;
  await refreshDevice({ user: { id: 1 } });
  assert.deepEqual(calls, []);
  assert.equal(await snapshot(local), before);
});

test('A copy holding changes still waiting to be sent is not written over', async () => {
  const local = await device(1);
  // Task 71 is in project 7: renamed without a signal, drawn in its copy and in «Next».
  await local.put('outbox', 'a', { id: 'x', method: 'PATCH', path: '/api/tasks/71', body: { title: 'Mine' } });
  await local.put('copy', 'project:7', {
    owner: 1, id: 7, project: { id: 7, name: 'Old' }, tasks: [{ id: 71, title: 'Mine' }], dependencies: [],
  });
  await refreshDevice({ user: { id: 1 } });
  assert.equal((await local.get('copy', 'project:7')).tasks[0].title, 'Mine', 'the edit stays');
  assert.deepEqual((await local.get('copy', 'next')).groups, [], '«Next» may hold it too');
  assert.equal((await local.get('copy', 'project:8')).tasks[0].title, 'Server', 'the others are brought');
  assert.equal((await local.get('copy', 'workspace')).projects[0].name, 'Server', 'a task\'s change leaves the workspace');

  // A project's own change holds the workspace and that project.
  await local.put('outbox', 'b', { id: 'y', method: 'PATCH', path: '/api/projects/9', body: { name: 'Mine' } });
  await local.put('copy', 'workspace', { owner: 1, user: { id: 1 }, users: [], projects: [{ id: 9, name: 'Mine' }] });
  await local.put('copy', 'project:9', { owner: 1, id: 9, project: { id: 9, name: 'Mine' }, tasks: [], dependencies: [] });
  await refreshDevice({ user: { id: 1 } });
  assert.equal((await local.get('copy', 'workspace')).projects[0].name, 'Mine');
  assert.equal((await local.get('copy', 'project:9')).project.name, 'Mine');
});

test('At most MAX_REQUESTS requests a call, the last opened first', async () => {
  const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  await device(1, { ids, statsOf: 12 });
  await refreshDevice({ user: { id: 1 } });
  assert.equal(calls.length, MAX_REQUESTS);
  assert.equal(calls.at(-1), '/api/projects/12/tasks', 'the least recent project last, its dashboard left out');
});

test('A project the server no longer gives is let go of the copy', async () => {
  const local = await device(1);
  goneIds.add(8);
  try {
    await refreshDevice({ user: { id: 1 } });
  } finally {
    goneIds.delete(8);
  }
  assert.equal(await local.get('copy', 'project:8'), undefined);
  assert.deepEqual((await local.get('copy', 'projects')).ids, [7, 9]);
  assert.ok(!calls.includes('/api/projects/8/stats'));
});
