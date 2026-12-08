/**
 * Someone else's copy on this device. A's session ends
 * without signing out, with A's projects kept on the device; B signs in to Cronum Work and opens
 * Projects. The shell already knows it is B (`services.user`): A's copy is not drawn, not even for
 * the moment the server takes, nothing of it is read meanwhile, and once the server says who is in
 * it goes, with the changes A left unsent. Without a signal B gets the frame, empty, saying it
 * needs the connection —not Projects' own sign-in form, B is signed in— and the start goes on when
 * the server answers. And the safety net's notice, shown while a slow start was on its way, goes
 * once the frame is there.
 *
 * Projects is mounted for real, in the kit's fake DOM with the few pieces of a page it lacks; the
 * network is answered here and the device is in memory. The texts are their keys (no catalog loads).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom, FakeElement, FakeEventTarget } from '../server/suite/test/fake-dom.js';
import { memoryLocal } from '../public/suite/local.js';

/* ------------------------------- the page -------------------------------- */

const document = installFakeDom();
document.visibilityState = 'visible';
// What the kit's frame and Projects' views use of a page beyond the fake DOM.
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
globalThis.window = new FakeEventTarget();
globalThis.CustomEvent = class CustomEvent { constructor(type, options) { this.type = type; this.detail = options?.detail; } };
globalThis.ResizeObserver = class ResizeObserver { observe() {} unobserve() {} disconnect() {} };
globalThis.getComputedStyle = () => ({ display: 'block', overflowY: 'visible', getPropertyValue: () => '' });
Object.defineProperty(globalThis, 'navigator', { configurable: true, get: () => ({ onLine: true }) });

/* ------------------------------- the server ------------------------------ */

const ANA = { id: 1, display_name: 'Ana' };
const BEN = { id: 2, display_name: 'Ben' };
/** Whether it can be reached, who its session is, and an answer to /api/bootstrap held back until released. */
const server = { there: true, user: BEN, hold: null };
globalThis.fetch = async (url) => {
  const path = String(url);
  if (!server.there) throw new TypeError('Failed to fetch');
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (path === '/api/bootstrap') {
    await server.hold;
    if (!server.there) throw new TypeError('Failed to fetch');
    return json(200, {
      user: server.user, users: [],
      // Two, so the start opens «Next» (with one it goes straight into it).
      projects: [9, 10].map((id) => ({ id, name: 'BENS-PROJECT', status: 'active', my_role: 'owner', is_mine: true, owner_id: 2, members: [] })),
      offers: [],
    });
  }
  if (path.startsWith('/api/next')) return json(200, { groups: [] });
  if (path === '/api/projects?archived=1') return json(200, []);
  if (path === '/version') return json(200, { version: 'test' });
  return json(404, { error: 'not_found' });
};

const copy = await import('../public/js/copy.js');
const { state } = await import('../public/js/store.js');
const main = await import('../public/js/main.js');

/** A device where Ana's session ended without signing out: her copy, and a change she left unsent. */
async function anasDevice() {
  const local = memoryLocal();
  copy.useLocal(local);
  await local.put('copy', 'workspace', { owner: 1, user: ANA, users: [], projects: [{ id: 7, name: 'ANAS-PROJECT' }, { id: 8, name: 'ANAS-PROJECT' }] });
  await local.put('copy', 'next', { owner: 1, groups: [{ key: 'today', tasks: [{ id: 71, title: 'ANAS-TASK', project_id: 7 }] }] });
  await local.put('copy', 'project:7', { owner: 1, id: 7, project: { id: 7, name: 'ANAS-PROJECT' }, tasks: [], dependencies: [] });
  await local.put('copy', 'projects', { owner: 1, ids: [7] });
  await local.put('meta', 'queue-owner', 1);
  await local.put('outbox', 'a', { id: 'op-a', method: 'PATCH', path: '/api/tasks/71', body: { status: 'done' } });
  Object.assign(server, { there: true, user: BEN, hold: null });
  Object.assign(state, { user: null, users: [], projects: [], archived: [], groups: [], project: null, tasks: [], offline: false, view: { kind: 'next' } });
  return local;
}

/** Projects in a window of Cronum Work, whose shell says `user` is signed in. */
function windowOf(user) {
  return {
    embedded: true, module: 'projects', base: '/projects/', signal: new AbortController().signal,
    route: () => '', navigate() {}, onRoute() {}, active: () => true,
    services: { user: () => user, language: { current: () => 'es', onChange() {} }, theme: { current: () => 'light', set() {} } },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/* -------------------------------- the copy ------------------------------- */

test('The copy is given only to whoever the shell says is signed in; someone else\'s is not read, and goes when the server says', async () => {
  const local = await anasDevice();
  assert.equal((await copy.readCopy({ whose: 1 }))?.user.id, 1, 'Ana\'s own, to Ana');
  assert.equal((await copy.readCopy({ whose: '1' }))?.user.id, 1, 'an id as text is the same id');
  assert.equal((await copy.readCopy())?.user.id, 1, 'on its own (no shell) as always');

  assert.equal(await copy.readCopy({ whose: 2 }), null, 'not to Ben');
  assert.equal(await copy.readView({ kind: 'next' }), null, 'nor any view of it meanwhile');
  assert.equal(await copy.readView({ kind: 'project', id: 7 }), null);
  assert.equal((await local.get('copy', 'workspace')).owner, 1, 'nothing is forgotten before the server answers');

  await copy.keepWorkspace({ user: BEN, users: [], projects: [] });
  assert.equal(await local.get('copy', 'next'), undefined, 'her copy goes once the server says it is Ben');
  assert.equal(await local.count('outbox'), 0, 'and the change she left, never sent as Ben');
  assert.equal(await local.get('meta', 'queue-owner'), 2);
});

/* -------------------------------- the start ------------------------------ */

test('Ben in the shell, Ana\'s copy on the device: nothing of hers is drawn while the server answers', async () => {
  const local = await anasDevice();
  let release;
  server.hold = new Promise((resolve) => { release = resolve; });
  const root = new FakeElement('div');
  const mounting = main.mount(root, windowOf(BEN));
  await settle();
  assert.doesNotMatch(root.textContent, /ANAS-/, 'not even for the moment the server takes');

  release();
  const handle = await mounting;
  await settle();
  assert.equal(state.user?.id, 2);
  assert.match(root.textContent, /BENS-PROJECT/, 'Ben\'s, as the server gives them');
  assert.doesNotMatch(root.textContent, /ANAS-/);
  assert.equal(await local.get('copy', 'project:7'), undefined, 'her copy went');
  handle.unmount();
});

test('The same person in the shell: the copy is drawn at once, as before', async () => {
  await anasDevice();
  server.user = ANA;
  let release;
  server.hold = new Promise((resolve) => { release = resolve; });
  const root = new FakeElement('div');
  const mounting = main.mount(root, windowOf(ANA));
  await settle();
  assert.match(root.textContent, /ANAS-PROJECT/, 'drawn before the server answers');
  assert.match(root.textContent, /ANAS-TASK/, 'her «Next» too');
  release();
  (await mounting).unmount();
});

test('Without a signal: the frame waits, empty, instead of a sign-in form, and the start goes on when the server answers', async () => {
  const local = await anasDevice();
  server.there = false;
  const root = new FakeElement('div');
  const handle = await main.mount(root, windowOf(BEN));
  await settle();
  assert.equal(root.querySelectorAll('.kit-signin').length, 0, 'no sign-in form: Ben is signed in');
  assert.equal(root.querySelectorAll('.kit-app').length, 1, 'the frame');
  const text = root.textContent;
  assert.match(text, /kit\.offline\.title/, 'saying it needs the connection');
  assert.match(text, /errors\.offline/, 'its banner: the server can\'t be reached');
  assert.doesNotMatch(text, /kit\.offline\.banner/, 'not «n changes kept here»: they are Ana\'s');
  assert.doesNotMatch(text, /ANAS-|sidebar\.empty/, 'nothing of hers, and no «none yet»: not known yet');
  assert.equal(root.querySelectorAll('.kit-side__foot').length, 0, 'nothing to make: it would go in her queue');
  assert.equal((await local.get('copy', 'workspace')).owner, 1, 'her copy waits for the server');

  // The server is back: the banner's Retry, as the signal coming back does.
  server.there = true;
  const retry = root.querySelectorAll('button').find((button) => /kit\.retry/.test(button.textContent));
  retry.click();
  await settle();
  assert.equal(state.user?.id, 2);
  assert.equal(state.waiting, false);
  assert.match(root.textContent, /BENS-PROJECT/);
  assert.equal(root.querySelectorAll('.kit-side__foot').length, 1, 'and what makes a project, now');
  assert.doesNotMatch(root.textContent, /kit\.offline\.title/);
  assert.equal(await local.count('outbox'), 0, 'Ana\'s change went with her copy, unsent');
  handle.unmount();
});

test('The safety net\'s notice, shown while a slow start was on its way, goes once the frame is there', async (t) => {
  await anasDevice();
  let release;
  server.hold = new Promise((resolve) => { release = resolve; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = new FakeElement('div');
  const mounting = main.mount(root, windowOf(BEN));
  for (let i = 0; i < 20; i++) await Promise.resolve();
  t.mock.timers.tick(4000);
  assert.equal(root.querySelectorAll('.boot-failed').length, 1, 'four seconds without a frame: the notice');
  t.mock.timers.reset();
  release();
  const handle = await mounting;
  await settle();
  assert.equal(root.querySelectorAll('.kit-app').length, 1);
  assert.equal(root.querySelectorAll('.boot-failed').length, 0, 'gone with the frame');
  handle.unmount();
});
