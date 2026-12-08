/**
 * Opening a project or a view: while it comes, nothing of the project before stands
 * for it —its name, its buttons, its add bar—; refused by the server (deleted, or
 * the person's place in it gone), it says it can't be opened, with nothing of the one before; and
 * without a signal, one the device never kept, or the overview with no copy, says it isn't on this
 * device instead of «This project is empty» with an add bar, or «Loading…» for ever.
 * Checked on the store with the API answered here and the device in memory; what
 * the views draw of it is read on their code. No browser runs.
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

const projects = [
  { id: 1, name: 'House', my_role: 'owner', progress: 10 },
  { id: 2, name: 'Shop', my_role: 'viewer', progress: 20 },
  { id: 3, name: 'Gone', my_role: 'member', progress: 30 },
  { id: 4, name: 'Never kept', my_role: 'owner', progress: 40 },
];

let online = true;
const calls = [];
/** Answers waiting to be let go, by path: a slow link. */
const held = new Map();
globalThis.fetch = (url, { method = 'GET' } = {}) => {
  if (!online) return Promise.reject(new TypeError('Failed to fetch'));
  const path = String(url);
  calls.push(`${method} ${path}`);
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  const answer = () => {
    if (path === '/api/bootstrap') return json(200, { user: { id: 1 }, users: [], projects: projects.filter((p) => p.id !== 3), offers: [] });
    const read = /^\/api\/projects\/(\d+)\/tasks$/.exec(path);
    if (read) {
      const id = Number(read[1]);
      if (id === 3) return json(404, { error: 'project_not_found' });
      return json(200, { project: projects.find((p) => p.id === id), tasks: [{ id: id * 10, project_id: id, title: 'A task' }], dependencies: [] });
    }
    if (path === '/api/overview') return json(200, { projects: [] });
    return json(404, { error: 'not_found' });
  };
  if (held.has(path)) return new Promise((resolve) => held.get(path).push(() => resolve(answer())));
  return Promise.resolve(answer());
};
const hold = (path) => held.set(path, []);
const letGo = (path) => { const waiting = held.get(path) || []; held.delete(path); waiting.forEach((go) => go()); };

const copy = await import('../public/js/copy.js');
const device = memoryLocal();
copy.useLocal(device);
const store = await import('../public/js/store.js');
const sync = await import('../public/js/sync.js');
const { state } = store;
sync.openSync({ onOffline: (value) => { state.offline = value; } });

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Projects open on «House» (1), its tasks drawn. */
async function onHouse() {
  online = true;
  sync.sawSignal();
  await copy.keepWorkspace({ user: { id: 1 }, users: [], projects });
  Object.assign(state, {
    user: { id: 1 }, projects: projects.map((p) => ({ ...p })), archived: [],
    view: { kind: 'project', id: 1 }, project: { ...projects[0] }, tasks: [{ id: 10, project_id: 1 }],
    dependencies: [], groups: [], overview: null, detailId: null, unavailable: null,
  });
  calls.length = 0;
}

test('Opening another project, nothing of the one before stands for it while it comes', async () => {
  await onHouse();
  hold('/api/projects/2/tasks');
  store.openProject(2);
  assert.equal(state.project, null, 'the project before is not the one on screen');
  assert.equal(store.shownProject(), null);
  assert.deepEqual(state.tasks, []);
  assert.equal(store.canEdit(), false, 'the role is the new one\'s (a viewer), not the owner\'s of the one before');
  assert.equal(store.canManage(), false);
  letGo('/api/projects/2/tasks');
  await settle();
  assert.equal(store.shownProject()?.name, 'Shop', 'drawn once it comes');
});

test('The project before, if it is still in the state, is not the one shown', async () => {
  await onHouse();
  state.view = { kind: 'project', id: 2 };
  assert.equal(store.shownProject(), null, 'House is in the state, Shop on screen');
  assert.equal(store.canEdit(), false, 'by Shop\'s role, from its sidebar entry');
});

test('Refused by the server, it says it can\'t be opened, with nothing of the project before', async () => {
  await onHouse();
  state.detailId = 10;
  store.openProject(3);
  await settle();
  await settle();
  assert.equal(store.unavailableView(), 'refused');
  assert.equal(state.project, null);
  assert.deepEqual(state.tasks, []);
  assert.equal(state.detailId, null, 'a task of the project before is not left open');
  assert.equal(store.shownProject(), null, 'so no add bar, nor the «…» of the project before');
  assert.deepEqual(calls, ['GET /api/projects/3/tasks'], 'no request more for it');
  store.openNext();
  assert.equal(store.unavailableView(), null, 'another view, another story');
});

test('Without a signal, a project the device never kept says so: no figures, no empty list to add to', async () => {
  await onHouse();
  await copy.keepView({ kind: 'project', id: 2 }, { project: projects[1], tasks: [{ id: 20, title: 'Kept' }], dependencies: [] });
  online = false;
  sync.sawNoSignal();

  store.openProject(4);
  await settle();
  await settle();
  assert.equal(store.unavailableView(), 'notKept');
  assert.equal(state.project, null, 'not its sidebar figures over an empty list');
  assert.deepEqual(state.tasks, []);
  assert.equal(store.shownProject(), null, 'so no add bar either (views.js renderProject)');

  store.openProject(2);
  await settle();
  await settle();
  assert.equal(store.unavailableView(), null, 'one the device keeps is drawn from it');
  assert.equal(state.tasks[0].title, 'Kept');
  assert.equal(store.shownProject()?.name, 'Shop');
});

test('…a project made offline and never kept is drawn empty, as it is', async () => {
  await onHouse();
  online = false;
  sync.sawNoSignal();
  state.projects = [...state.projects, { id: 'tmp-new', name: 'Made offline', my_role: 'owner', pending: true }];
  store.openProject('tmp-new');
  await settle();
  await settle();
  assert.equal(store.unavailableView(), null);
  assert.equal(store.shownProject()?.name, 'Made offline');
});

test('…and so does «All projects» with no copy, instead of «Loading…» for ever', async () => {
  await onHouse();
  online = false;
  sync.sawNoSignal();
  store.openOverview();
  await settle();
  await settle();
  assert.equal(state.loading, false);
  assert.equal(store.unavailableView(), 'notKept');

  await copy.keepView({ kind: 'overview' }, { projects: [{ id: 1, name: 'House' }] });
  store.openOverview();
  await settle();
  await settle();
  assert.equal(store.unavailableView(), null);
  assert.equal(state.overview[0].name, 'House');

  online = true;
  sync.sawSignal();
});

test('The views draw only the project on screen, and say what can\'t be shown', () => {
  const views = readFileSync(new URL('../public/js/views.js', import.meta.url), 'utf8');
  const project = views.slice(views.indexOf('function renderProject('), views.indexOf('function viewBar('));
  assert.match(project, /const project = shownProject\(\);\s*if \(!project\) \{/, 'renderProject');
  assert.ok(project.indexOf('addBar(project)') > project.indexOf('if (!project)'), 'its add bar only with it');
  const head = views.slice(views.indexOf('function paintViewHead('), views.indexOf('/* --- «Next» view --- */'));
  assert.match(head, /const project = onProject \? shownProject\(\) : null;/, 'the head\'s «…» only for the project on screen');
  assert.match(head, /actions: project \? headMenu\(project\) : \[\]/);
  assert.match(head, /const named = project \|\| \(onProject \? projectById\(state\.view\.id\) : null\);/, 'named from its sidebar entry meanwhile');
  const main = views.slice(views.indexOf('function drawMain('), views.indexOf('function headMenu('));
  assert.ok(main.indexOf('unavailableView()') > 0 && main.indexOf('unavailableView()') < main.indexOf('renderOverview(main)'),
    'what can\'t be shown is said before any view is drawn');
});
