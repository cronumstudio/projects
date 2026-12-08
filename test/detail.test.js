/**
 * A task's panel and what opens from it: each section
 * below names what it checks.
 *
 * Projects is mounted for real in the kit's fake DOM, with the few pieces of a page it lacks (as
 * someone-else.test.js does); the network is answered here and the device is in memory. The texts
 * are their keys (no catalog loads).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom, FakeElement, FakeEventTarget } from '../server/suite/test/fake-dom.js';
import { memoryLocal } from '../public/suite/local.js';

/* ------------------------------- the page -------------------------------- */

const document = installFakeDom();
document.visibilityState = 'visible';
document.activeElement = document.body;
Object.defineProperty(FakeElement.prototype, 'classList', {
  get() {
    const names = () => (this.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    const set = (list) => this.setAttribute('class', [...new Set(list)].join(' '));
    return {
      add: (...more) => set([...names(), ...more]),
      remove: (...less) => set(names().filter((name) => !less.includes(name))),
      toggle: (name, force) => {
        const on = force ?? !names().includes(name);
        set(on ? [...names(), name] : names().filter((other) => other !== name));
        return on;
      },
      contains: (name) => names().includes(name),
    };
  },
});
FakeElement.prototype.before = function before(...nodes) {
  for (const node of nodes) {
    this.parentNode.append(node);
    const siblings = this.parentNode.childNodes;
    siblings.splice(siblings.indexOf(this), 0, siblings.pop());
  }
};
// Selectors of more than one step: `:scope > a`, `a b`, and lists of them.
const findAll = FakeElement.prototype.querySelectorAll;
const isA = (node, simple) => findAll.call({ all: () => [node] }, simple).length > 0;
FakeElement.prototype.querySelectorAll = function querySelectorAll(selector) {
  if (selector.includes(',')) {
    const found = new Set(selector.split(',').flatMap((part) => this.querySelectorAll(part.trim())));
    return this.all().filter((node) => found.has(node));
  }
  const scoped = /^:scope > (.+)$/.exec(selector.trim());
  if (scoped) return this.children.filter((child) => isA(child, scoped[1]));
  const [first, ...rest] = selector.trim().split(/\s+/);
  let nodes = findAll.call(this, first);
  for (const step of rest) nodes = [...new Set(nodes.flatMap((node) => node.all().filter((below) => isA(below, step))))];
  return nodes;
};
// What the panel uses of a page beyond the fake DOM: custom properties, the focus, `matches`.
Object.defineProperty(FakeElement.prototype, 'style', {
  configurable: true,
  get() { return (this._style ||= { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; } }); },
  set(value) { this._style = value; },
});
FakeElement.prototype.focus = function focus() { document.activeElement = this; };
FakeElement.prototype.blur = function blur() { if (document.activeElement === this) document.activeElement = document.body; };
FakeElement.prototype.matches = function matches(selector) { return this.closest(selector) === this; };
FakeElement.prototype.setSelectionRange = function setSelectionRange() {};
globalThis.window = new FakeEventTarget();
globalThis.CustomEvent = class CustomEvent { constructor(type, options) { this.type = type; this.detail = options?.detail; } };
globalThis.ResizeObserver = class ResizeObserver { observe() {} unobserve() {} disconnect() {} };
globalThis.getComputedStyle = () => ({ display: 'block', overflowY: 'visible', getPropertyValue: () => '' });
Object.defineProperty(globalThis, 'navigator', { configurable: true, get: () => ({ onLine: true }) });
const remembered = new Map();
globalThis.localStorage = {
  getItem: (key) => (remembered.has(key) ? remembered.get(key) : null),
  setItem: (key, value) => { remembered.set(key, String(value)); },
  removeItem: (key) => { remembered.delete(key); },
};

/* ------------------------------- the server ------------------------------ */

const ANA = { id: 1, display_name: 'Ana', username: 'ana', avatar_color: '#c2407c' };
const BEN = { id: 2, display_name: 'Ben', username: 'ben', avatar_color: '#2564cf' };
const team = (role) => [{ user_id: 1, display_name: 'Ana', role: 'owner' }, { user_id: 2, display_name: 'Ben', role }];
// Ben takes part in Ana's two projects: he edits the garden and only looks at the shop.
const PROJECTS = [
  { id: 9, name: 'Garden', icon: '🌱', color: '#0e7c86', status: 'active', my_role: 'member', is_mine: false, owner_id: 1, members: team('member'), progress: 0 },
  { id: 10, name: 'Shop', icon: '🛒', color: '#2564cf', status: 'active', my_role: 'viewer', is_mine: false, owner_id: 1, members: team('viewer'), progress: 0 },
];
const task = (id, projectId, fields = {}) => ({
  id, project_id: projectId, parent_id: null, depth: 0, title: `Task ${id}`, notes: null, status: 'todo',
  start_date: '2027-03-01', end_date: '2027-03-05', duration: 5, progress: 0, expected: null, priority: 'none',
  assignee_id: null, assignee: null, is_milestone: false, dates_locked: false, duration_days: null, anchor: 'dates',
  auto_scheduled: false, pinned_to_today: false, inherited_dates: false, has_children: false, state: 'upcoming',
  blocked: false, blocked_by: [], slack: null, critical: false, conflicts: [], sort_order: id, created_by: 1, files: [],
  ...fields,
});

const server = { tasks: [], calls: [], public: { url: null, embed: true } };
function seed() {
  server.tasks = [
    task(91, 9, { title: 'Water the beds', assignee_id: 1, assignee: ANA }),
    task(92, 9, { title: 'Dig' }),
    task(93, 9, { title: 'Plant' }),
    task(101, 10, { title: 'Count the stock' }),
  ];
  server.calls = [];
  server.public = { url: null, embed: true };
}
const projectOf = (id) => PROJECTS.find((p) => p.id === id);
const viewOf = (id) => ({ project: projectOf(id), tasks: server.tasks.filter((t) => t.project_id === id), dependencies: [] });
let nextId = 200;

globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
  const path = String(url);
  const data = body ? JSON.parse(body) : null;
  server.calls.push({ method, path, body: data });
  const json = (status, answer) => ({ ok: status < 400, status, json: async () => answer });
  if (path === '/api/bootstrap') return json(200, { user: BEN, users: [ANA, BEN], projects: PROJECTS, offers: [] });
  if (path.startsWith('/api/next')) {
    const open = server.tasks.filter((t) => t.status !== 'done' && !t.has_children);
    return json(200, { days: 7, groups: [{ key: 'later', tasks: open.map((t) => ({ ...t, project: { ...projectOf(t.project_id), members: undefined } })) }] });
  }
  if (path === '/api/projects?archived=1') return json(200, []);
  const tasksOf = /^\/api\/projects\/(\d+)\/tasks$/.exec(path);
  if (tasksOf && method === 'GET') return json(200, viewOf(Number(tasksOf[1])));
  if (tasksOf && method === 'POST') {
    const parent = server.tasks.find((t) => t.id === data.parent_id);
    if (parent) parent.has_children = true;
    const made = task(nextId++, Number(tasksOf[1]), { title: data.title, parent_id: data.parent_id ?? null, depth: parent ? 1 : 0, start_date: null, end_date: null });
    server.tasks.push(made);
    return json(201, made);
  }
  const one = /^\/api\/tasks\/(\d+)$/.exec(path);
  if (one && method === 'PATCH') {
    const changed = server.tasks.find((t) => t.id === Number(one[1]));
    Object.assign(changed, data);
    if (data.is_milestone || ('start_date' in data && 'end_date' in data && data.start_date === data.end_date)) changed.duration = 1;
    return json(200, { ...changed, ...viewOf(changed.project_id) });
  }
  if (path === '/api/projects/9/public' && method === 'GET') {
    return json(200, { url: server.public.url, since: server.public.url ? '2026-11-01T10:00:00Z' : null, embed: server.public.embed });
  }
  return json(404, { error: 'not_found' });
};

const copy = await import('../public/js/copy.js');
const store = await import('../public/js/store.js');
const main = await import('../public/js/main.js');
const { state } = store;

/** Projects in a window of Cronum Work, Ben signed in to the shell. */
const windowOf = (user) => ({
  embedded: true, module: 'projects', base: '/projects/', signal: new AbortController().signal,
  route: () => '', navigate() {}, onRoute() {}, active: () => true,
  services: { user: () => user, language: { current: () => 'es', onChange() {} }, theme: { current: () => 'light', set() {} } },
});

const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
/** What was changed, the account's time zone told at the start left out. */
const writes = () => server.calls.filter((c) => c.method !== 'GET' && c.path !== '/api/me');

/** Projects mounted afresh, on a device with nothing kept, «Next» on screen (two projects). */
async function mounted() {
  seed();
  const local = memoryLocal();
  copy.useLocal(local);
  Object.assign(state, {
    user: null, users: [], projects: [], archived: [], groups: [], project: null, tasks: [], dependencies: [],
    offline: false, view: { kind: 'next' }, detailId: null, pending: 0,
  });
  document.activeElement = document.body;
  const root = new FakeElement('div');
  const handle = await main.mount(root, windowOf(BEN));
  await settle();
  return { root, handle, local };
}

const detailOf = (root) => root.querySelector('[data-part="detail"]');
const taskOpen = (root) => root.querySelector('.kit-app').hasAttribute('data-task');

/* --------------------------- «Next» --------------------------- */

test('From «Next», a task of a project one edits opens editable, with its own team and its assignee', async () => {
  const { root, handle } = await mounted();
  assert.equal(state.view.kind, 'next');
  assert.equal(state.project, null, '«Next» has no project open');
  store.openDetail(91);
  const detail = detailOf(root);
  const title = detail.querySelector('.detail__title');
  assert.equal(title.hasAttribute('disabled'), false, 'its fields can be changed, by Ben\'s role in the garden');
  const assignee = detail.querySelectorAll('select').find((s) => s.querySelectorAll('option').some((o) => o.textContent === 'Ana'));
  assert.ok(assignee, 'the team of the task\'s own project is offered');
  assert.equal(assignee.querySelectorAll('option').find((o) => o.hasAttribute('selected'))?.textContent, 'Ana', 'and Ana\'s task says Ana, not «Unassigned»');

  title.value = 'Water the beds at dawn';
  title.dispatch('change');
  await settle();
  assert.deepEqual(writes().map((c) => [c.method, c.path, c.body]), [['PATCH', '/api/tasks/91', { title: 'Water the beds at dawn' }]]);
  handle.unmount();
});

test('…and one of a project one only looks at stays read only', async () => {
  const { root, handle } = await mounted();
  store.openDetail(101);
  const detail = detailOf(root);
  assert.equal(detail.querySelector('.detail__title').hasAttribute('disabled'), true);
  assert.ok(detail.querySelectorAll('input').filter((i) => i.getAttribute('type') === 'date').every((i) => i.hasAttribute('disabled')));
  handle.unmount();
});

/* ------------------------ a task gone ------------------------ */

test('The open task gone from the server\'s answer closes the panel, back to the list', async () => {
  const { root, handle } = await mounted();
  store.openProject(9);
  await settle();
  store.openDetail(93);
  assert.equal(taskOpen(root), true);
  server.tasks = server.tasks.filter((t) => t.id !== 93);   // a teammate threw it away
  await store.loadView({ quiet: true });
  assert.equal(state.detailId, null);
  assert.equal(taskOpen(root), false, 'its screen closed');

  // A saved route naming a task deleted since, in the project open: it doesn't open on nothing.
  store.openDetail(93);
  assert.equal(state.detailId, null);
  assert.equal(taskOpen(root), false);
  handle.unmount();
});

test('…but not while it may still come: the project loading, a copy drawn first, a creation on its way', async () => {
  const { handle } = await mounted();
  store.openProject(9);
  state.detailId = 93;   // a notice's task: it opens when the project's tasks arrive
  assert.equal(store.openTaskGone(), false, 'loading');
  await settle();
  assert.equal(state.detailId, 93, 'and opens');

  // The start draws the device's copy before the server answers: a task someone made since isn't in it.
  store.restoreCopy({ user: BEN, users: [], projects: PROJECTS, project: { id: 9, ...viewOf(9) } }, { kind: 'project', id: 9 });
  state.detailId = 555;
  assert.equal(store.openTaskGone(), false, 'not said by the copy');
  store.notify('detail');
  assert.equal(state.detailId, 555, 'its panel waits');
  await store.loadView({ quiet: true });
  assert.equal(state.detailId, null, 'said by the server: it closes');

  // Made here without a signal, its provisional id swaps for the real one in a moment.
  state.detailId = 'tmp-abc';
  state.pending = 1;
  assert.equal(store.openTaskGone(), false);
  state.pending = 0;
  assert.equal(store.openTaskGone(), true, 'once nothing waits, it was refused: gone');
  state.detailId = null;
  handle.unmount();
});

/* ----------------------- adding parts ----------------------- */

test('A part added from the panel shows at once, and its field keeps the focus for the next one', async () => {
  const { root, handle } = await mounted();
  store.openProject(9);
  await settle();
  store.openDetail(93);
  const field = detailOf(root).querySelector('.breakdown__new');
  assert.equal(field.getAttribute('data-keep'), 'yes', 'it doesn\'t hold the redraw back');
  field.focus();
  field.value = 'Buy the seeds';
  await field.listeners.keydown[0]({ key: 'Enter' });
  await settle();
  const detail = detailOf(root);
  assert.ok(detail.querySelectorAll('.breakdown__title').some((b) => b.textContent === 'Buy the seeds'), 'the new part is in the list');
  const again = detail.querySelector('.breakdown__new');
  assert.notEqual(again, field, 'drawn again');
  assert.equal(document.activeElement, again, 'with the focus in the field, to type the next one');

  // Half typed, a redraw from elsewhere (a teammate's change) leaves it as it was.
  again.value = 'Wat';
  store.notify('detail');
  const now = detailOf(root).querySelector('.breakdown__new');
  assert.equal(now.value, 'Wat');
  assert.equal(document.activeElement, now);
  handle.unmount();
});

/* --------------------- the iPhone's dates --------------------- */

const dateInputs = (root) => detailOf(root).querySelectorAll('input').filter((i) => i.getAttribute('type') === 'date');

test('A day picked is saved on `input` as on `change`, after a pause, and never a half typed one', async () => {
  const { root, handle } = await mounted();
  store.openProject(9);
  await settle();
  store.openDetail(92);
  const [start] = dateInputs(root);
  start.value = '2027-02-26';
  start.dispatch('input');
  await settle();
  assert.equal(writes().length, 0, 'it waits for the picking to settle');
  await settle(450);
  assert.deepEqual(writes().map((c) => c.body), [{ start_date: '2027-02-26', anchor: 'dates' }]);

  // Half rubbed out, a date field reads as empty: that is no reason to take the date away.
  const [field] = dateInputs(root);
  field.value = '';
  field.validity = { badInput: true };
  field.dispatch('input');
  await settle(450);
  assert.equal(writes().length, 1);
  handle.unmount();
});

test('Without any event, as the iPhone may leave it: saved after the field is left, and before it goes', async () => {
  const { root, handle } = await mounted();
  store.openProject(9);
  await settle();
  store.openDetail(92);
  const [, end] = dateInputs(root);
  end.value = '2027-03-09';
  end.dispatch('blur');
  await settle(450);
  assert.deepEqual(writes().at(-1).body, { end_date: '2027-03-09', anchor: 'dates' }, 'once the field is left');

  const [start] = dateInputs(root);
  start.value = '2027-02-27';
  store.openDetail(93);   // another task opens: the field goes
  await settle();
  assert.deepEqual(writes().at(-1), { method: 'PATCH', path: '/api/tasks/92', body: { start_date: '2027-02-27', anchor: 'dates' } }, 'before it goes');

  const [day] = dateInputs(root);
  day.value = '2027-03-02';
  document.visibilityState = 'hidden';
  document.dispatch('visibilitychange');
  document.visibilityState = 'visible';
  await settle();
  assert.deepEqual(writes().at(-1)?.path, '/api/tasks/93', 'the app put in the background');
  assert.deepEqual(writes().at(-1)?.body, { start_date: '2027-03-02', anchor: 'dates' });

  const [, last] = dateInputs(root);
  last.value = '2027-03-12';
  handle.pause();
  await settle();
  assert.deepEqual(writes().at(-1)?.body, { end_date: '2027-03-12', anchor: 'dates' }, 'Cronum Work pausing Projects');
  handle.resume();
  await settle();
  handle.unmount();
});

test('…and Cronum Work putting Projects away: the day waits in the queue, to go while it is away', async () => {
  const { root, handle, local } = await mounted();
  store.openProject(9);
  await settle();
  store.openDetail(92);
  const [start] = dateInputs(root);
  start.value = '2027-02-25';
  const before = writes().length;
  handle.unmount();
  await settle(100);
  assert.equal(writes().length, before, 'nothing goes from a Projects off the page');
  const queued = (await local.entries('outbox')).map(([, op]) => [op.method, op.path, op.body]);
  assert.deepEqual(queued, [['PATCH', '/api/tasks/92', { start_date: '2027-02-25', anchor: 'dates' }]], 'it waits in the queue');
});

/* ----------------------- the milestone ----------------------- */

const { milestoneChange } = await import('../public/js/offline-model.js');

test('From «Next» too, the switch is there for a task one edits, and doesn\'t move for one only looked at', async () => {
  const { root, handle } = await mounted();
  store.openDetail(91);
  assert.equal(detailOf(root).querySelector('.kit-switch').hasAttribute('disabled'), false);
  store.openDetail(101);
  assert.equal(detailOf(root).querySelector('.kit-switch').hasAttribute('disabled'), true);
  handle.unmount();
});

test('The switch makes a task a milestone of its one day, and the panel shows that day alone', async () => {
  const { root, handle } = await mounted();
  store.openProject(9);
  await settle();
  store.openDetail(92);
  const before = state.tasks.find((t) => t.id === 92);
  const sent = milestoneChange(before, true);
  assert.deepEqual(sent, { is_milestone: true, start_date: '2027-03-01', end_date: '2027-03-01', anchor: 'dates' });
  detailOf(root).querySelector('.kit-switch').click();
  await settle();
  assert.deepEqual(writes().at(-1), { method: 'PATCH', path: '/api/tasks/92', body: sent });
  const detail = detailOf(root);
  assert.equal(detail.querySelector('.kit-switch').getAttribute('aria-checked'), 'true');
  assert.equal(detail.querySelectorAll('input').filter((i) => i.getAttribute('type') === 'date').length, 1, 'one day, no start and end');
  assert.equal(detail.querySelector('.breakdown__new'), null, 'and no parts to add to a moment');

  // Moved, its one day is both its dates; switched off, it is a task of that day.
  const day = detail.querySelectorAll('input').find((i) => i.getAttribute('type') === 'date');
  day.value = '2027-04-20';
  day.dispatch('change');
  await settle(450);
  assert.deepEqual(writes().at(-1).body, { start_date: '2027-04-20', end_date: '2027-04-20', anchor: 'dates' });
  detailOf(root).querySelector('.kit-switch').click();
  await settle();
  assert.deepEqual(writes().at(-1).body, { is_milestone: false, start_date: '2027-04-20', end_date: '2027-04-20', anchor: 'dates' });
  handle.unmount();
});
