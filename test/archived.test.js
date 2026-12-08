/**
 * Archived projects. Archiving is finishing, and a project archived
 * left the sidebar, «Next» and the search with no way back: nothing read them, and a notice or a
 * link naming one opened nothing. Now a fold at the sidebar's end lists them and they open as any
 * other. The store with the API answered here, then what no browser runs here read on the code
 * (main.js and views.js need a page). And Projects' way out.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { memoryLocal } from '../public/suite/local.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');

/** Everything the page draws goes through here: a toast too. */
let drawn = 0;
const inert = () => {
  drawn += 1;
  return {
    append() {}, remove() {}, setAttribute() {}, addEventListener() {}, appendChild() {},
    style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
  };
};
globalThis.document = { querySelector: () => null, createElement: inert, createTextNode: inert, body: inert() };

/* ------------------------------ the store ------------------------------ */

const copy = await import('../public/js/copy.js');
const device = memoryLocal();
copy.useLocal(device);

let online = true;
let projects = [];
const calls = [];
/** Answers of GET ?archived=1 held back, for the case of two readings crossing. */
let hold = null;
globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
  if (!online) throw new TypeError('Failed to fetch');
  const where = String(url);
  calls.push(`${method} ${where}`);
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (method === 'GET' && where === '/api/bootstrap') {
    return json(200, { user: { id: 1 }, users: [], projects: projects.filter((p) => p.status !== 'archived'), offers: [] });
  }
  if (method === 'GET' && where === '/api/projects?archived=1') {
    const answer = projects.map((p) => ({ ...p }));
    if (hold) await hold.shift()?.();
    return json(200, answer);
  }
  const one = /^\/api\/projects\/(\d+)$/.exec(where);
  if (method === 'PATCH' && one) {
    const project = projects.find((p) => p.id === Number(one[1]));
    Object.assign(project, JSON.parse(body));
    return json(200, project);
  }
  if (method === 'DELETE' && one) {
    projects = projects.filter((p) => p.id !== Number(one[1]));
    return json(200, { ok: true });
  }
  const tasks = /^\/api\/projects\/(\d+)\/tasks$/.exec(where);
  if (method === 'GET' && tasks) {
    return json(200, { project: projects.find((p) => p.id === Number(tasks[1])), tasks: [], dependencies: [] });
  }
  if (method === 'GET' && where.startsWith('/api/next')) return json(200, { groups: [] });
  return json(404, { error: 'not_found' });
};

const store = await import('../public/js/store.js');
const sync = await import('../public/js/sync.js');
const { state } = store;
sync.openSync({ onCreated: store.adoptId, onCount: (n) => { state.pending = n; }, onOffline: (value) => { state.offline = value; } });

const reads = () => calls.filter((c) => c === 'GET /api/projects?archived=1').length;

/** One project in use, one archived, and nothing read of them yet. */
async function workspace() {
  online = true;
  hold = null;
  projects = [
    { id: 1, name: 'In use', status: 'active', my_role: 'owner', is_mine: true, members: [] },
    { id: 2, name: 'Put away', status: 'archived', my_role: 'owner', is_mine: true, members: [] },
  ];
  Object.assign(state, { archived: [], view: { kind: 'next' }, project: null, tasks: [], groups: [] });
  await store.loadWorkspace();
  calls.length = 0;
}

test('The archived are read apart: the workspace, and the device’s copy of it, stay the projects in use', async () => {
  await workspace();
  assert.equal(store.projectById(2), null, 'before reading them');
  await store.loadArchived();
  assert.deepEqual(calls, ['GET /api/projects?archived=1']);
  assert.deepEqual(state.archived.map((p) => p.id), [2], 'the answer brings every project: only the archived are kept');
  assert.deepEqual(state.projects.map((p) => p.id), [1], 'and they stay out of those in use');
  assert.equal(store.projectById(2).name, 'Put away', 'known, so a notice or a link can open it');
  const kept = await copy.readCopy();
  assert.deepEqual(kept.projects.map((p) => p.id), [1], 'nothing that reads the copy takes it for one in use');
});

test('An archived project opens and its tasks read like any other’s', async () => {
  await workspace();
  await store.loadArchived();
  store.openProject(2);
  await store.loadView();
  assert.equal(state.project.id, 2);
  assert.equal(store.canManage(), true, 'its head offers Configure, where it is reopened');
});

test('Bringing one back moves it over at once, as archiving one does the other way', async () => {
  await workspace();
  await store.loadArchived();
  await store.updateProject(2, { status: 'active' });
  assert.deepEqual(state.archived, [], 'out of the fold');
  assert.deepEqual(state.projects.map((p) => p.id), [1, 2], 'into the projects in use');
  await store.updateProject(1, { status: 'archived' });
  assert.deepEqual(state.archived.map((p) => p.id), [1]);
  assert.deepEqual(state.projects.map((p) => p.id), [2]);
});

test('A change that doesn’t touch its state doesn’t read them again: the answer weighs as much as every project', async () => {
  await workspace();
  await store.updateProject(1, { name: 'Renamed' });
  assert.equal(reads(), 0);
});

test('Without a signal nothing is said and what was known stays', async () => {
  await workspace();
  await store.loadArchived();
  online = false;
  const before = drawn;
  await store.loadArchived();
  assert.equal(drawn, before, 'no toast: it is a list at the foot, not what the person came for');
  assert.deepEqual(state.archived.map((p) => p.id), [2]);
});

test('An older answer, arriving late, is let go', async () => {
  await workspace();
  let letGo;
  const first = new Promise((resolve) => { letGo = resolve; });
  hold = [() => first];
  const older = store.loadArchived();
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  projects = projects.filter((p) => p.id !== 2);
  await store.loadArchived();
  assert.deepEqual(state.archived, [], 'the last one asked');
  letGo();
  await older;
  assert.deepEqual(state.archived, [], 'and not the one before it');
});

test('Deleted or left, it goes from the fold without reading them all again', async () => {
  await workspace();
  await store.loadArchived();
  calls.length = 0;
  await store.deleteProject(2);
  assert.deepEqual(state.archived, []);
  assert.equal(reads(), 0);
});

/* ------------------------------ on the code ----------------------------- */

const main = read('public', 'js', 'main.js');
const views = read('public', 'js', 'views.js');
/** A function's text, up to the brace that closes it at the start of a line. */
const body = (text, name) => {
  const at = text.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm'));
  assert.ok(at >= 0, name);
  const rest = text.slice(at);
  return rest.slice(0, rest.search(/^\}$/m));
};

test('A notice, a link and the start open an archived project: none asks only the projects in use', () => {
  assert.doesNotMatch(main, /state\.projects\.some\(/);
  // openRoute follows what a route names through followRoute, and tells the shell once where it lands.
  for (const name of ['openTarget', 'followRoute', 'startingView']) assert.match(body(main, name), /projectById\(target\.project\)/, name);
  assert.match(body(main, 'openRoute'), /followRoute\(route\)/);
});

test('The start knows the archived before deciding where a notice leads', () => {
  const reading = body(main, 'readArchived');
  assert.match(reading, /loadArchived\(\)/);
  assert.match(reading, /if \(target && !projectById\(target\.project\)\) await read;/, 'waited for only when it may be one of them');
  for (const name of ['startApp', 'startFromCopy']) {
    const text = body(main, name);
    assert.ok(text.lastIndexOf('readArchived(target)') > 0, name);
    assert.ok(text.lastIndexOf('readArchived(target)') < text.lastIndexOf('startingView(target)'), `${name}: before deciding`);
  }
});

test('The sidebar folds them at its end, with no projects in use too, and open while one of them is the view', () => {
  const sidebar = body(views, 'drawSidebar');
  assert.doesNotMatch(sidebar, /return;/, 'no project in use is no reason to leave the archived out');
  assert.match(sidebar, /navFold\(\{\s*label: t\('sidebar\.archived'\),\s*key: 'projects\.archived\.open',\s*keep:/);
  assert.ok(sidebar.indexOf('navFold(') > sidebar.indexOf('projectEntry(project)'), 'after those in use');
});

test('Nothing in the sidebar makes anything: a new project and the trash are the kit’s foot, under the fold', () => {
  const sidebar = body(views, 'drawSidebar');
  assert.doesNotMatch(sidebar, /projectDialog|projectsTrashDialog|navItem\(\{ label: t\('trash\./, 'no + of its own, no trash row');
  assert.match(sidebar, /navSection\(t\('kit\.usage\.items\.projects'\)\)\);/, 'the projects under their section’s plain label');
  assert.equal(sidebar.lastIndexOf('container.append('), sidebar.indexOf('container.append(navFold('), 'the fold is the last thing in it, over the foot');
  // None while the start waits for the server (main.js startWaiting, 0.107.0).
  assert.match(main, /foot: state\.waiting \? null : \{\s*create: \{ label: t\('sidebar\.newProject'\), onClick: \(\) => projectDialog\(\) \},\s*trash: \{ onClick: \(\) => projectsTrashDialog\(\) \},\s*\},/);
  // Tasks are added from the view's own bar: no floating +.
  const shell = /createShell\(\{([^}]*)\}\);/.exec(read('public', 'js', 'frame.js'))?.[1] || '';
  assert.match(shell, /\n\s*foot,\n/);
  assert.doesNotMatch(shell, /\bcreate\b:/);
  assert.doesNotMatch(read('public', 'css', 'styles.css'), /projects-nav__(?:add|title)/, 'their CSS went with them');
});

test('Its heading speaks every language', () => {
  for (const lang of ['en', 'es', 'fr', 'de', 'it']) {
    assert.ok(JSON.parse(read('public', 'i18n', `${lang}.json`))['sidebar.archived'], lang);
  }
});

test('Signing out: nothing of the device goes until the server has heard, and in Cronum Work the kit asks for every module', () => {
  const leave = body(main, 'leave');
  assert.match(leave, /if \(!place\.embedded && pendingCount\(\) && /, 'on its own it asks about its own changes; in a window the kit counts them all');
  assert.match(leave, /await signOut\(\{\s*ask: place\.embedded,\s*before: async \(\) => \{\s*live\?\.stop\(\);\s*await forgetCopy\(\);\s*\},\s*\}\);/);
  assert.equal(leave.match(/forgetCopy\(/g).length, 1, 'only in `before`: without a signal the copy and the queue stay');
});
