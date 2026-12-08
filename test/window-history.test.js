/**
 * Back in Cronum Work walks through Projects. In a window of the
 * shell, what the person opens —a project, a task, «Next»— is a new step of the window's history,
 * as in Tasks and Notes, and the shell's Back and Forward take Projects to each again; what
 * Projects does by itself —its start, a route the shell gave it, the server's answers, a task
 * thrown away— is written over the last step, so Back never lands on something that wasn't there.
 *
 * Projects is mounted for real, in the kit's fake DOM with the few pieces of a page it lacks (as
 * in someone-else.test.js); the network is answered here and the device is in memory. The shell is
 * a window with its history as Work keeps it (shell/work.js: navigate, Back, a link opened from
 * another module). The person's presses come as the browser gives them: handed down through the
 * window (capture), then to what answers them, then over. The texts are their keys.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryLocal } from '../public/suite/local.js';
import { installPage, press, settle, FakeElement } from './fake-page.mjs';

const { stored } = installPage();

/* ------------------------------- the server ------------------------------ */

const ANA = { id: 1, display_name: 'Ana', prefs: {} };
const project = (id, name) => ({
  id, name, icon: '📁', color: '#3b82f6', status: 'active', my_role: 'owner', is_mine: true, owner_id: 1,
  members: [], invitations: [], progress: 0, total: 1, done_count: 0, settings: {},
});
const task = (id, projectId, title) => ({
  id, project_id: projectId, title, status: 'todo', state: 'on_track', depth: 0, has_children: false,
  parent_id: null, start_date: null, end_date: null, progress: 0, priority: 'none', files: [],
});
const PROJECTS = { 3: project(3, 'Alpha'), 5: project(5, 'Beta') };
const TASKS = { 3: [task(31, 3, 'Survey'), task(32, 3, 'Build')], 5: [task(51, 5, 'Plant')] };

globalThis.fetch = async (url) => {
  const path = String(url);
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (path === '/api/bootstrap') return json(200, { user: ANA, users: [], projects: Object.values(PROJECTS), offers: [] });
  if (path.startsWith('/api/next')) return json(200, { groups: [] });
  if (path.startsWith('/api/search')) return json(200, { projects: [], tasks: [] });
  if (path === '/api/projects?archived=1') return json(200, []);
  const tasks = /^\/api\/projects\/(\d+)\/tasks$/.exec(path);
  if (tasks && PROJECTS[tasks[1]]) return json(200, { project: PROJECTS[tasks[1]], tasks: TASKS[tasks[1]], dependencies: [] });
  if (path === '/api/push/config') return json(200, { enabled: false });
  if (path === '/version') return json(200, { version: 'test' });
  return json(404, { error: 'not_found' });
};

const copy = await import('../public/js/copy.js');
const store = await import('../public/js/store.js');
const main = await import('../public/js/main.js');
const { state } = store;

/* -------------------------------- the shell ------------------------------ */

/**
 * A window of Cronum Work's shell, with its history as Work keeps it: a route the module tells
 * it is a new step, or written over the step it is on (`replace`); Back and Forward move through
 * the steps and send the window to theirs; a link from another module moves it and makes a step.
 */
function shellWindow(start = '') {
  const steps = [start];
  let at = 0;
  let route = start;
  const listeners = new Set();
  const goTo = (next) => {
    route = next;
    for (const fn of [...listeners]) fn(next);
  };
  const ctx = {
    embedded: true, module: 'projects', base: '/projects/', signal: new AbortController().signal,
    route: () => route,
    navigate(next, { replace = false } = {}) {
      if (next === route) return;
      route = next;
      if (replace) steps[at] = next;
      else {
        steps.splice(at + 1, Infinity, next);
        at += 1;
      }
    },
    onRoute(fn, { signal } = {}) {
      listeners.add(fn);
      signal?.addEventListener('abort', () => listeners.delete(fn), { once: true });
    },
    active: () => true,
    services: { user: () => ANA, language: { current: () => 'es', onChange() {} }, theme: { current: () => 'light', set() {} } },
  };
  return {
    ctx,
    get steps() { return [...steps]; },
    get at() { return at; },
    back() { at -= 1; goTo(steps[at]); },
    forward() { at += 1; goTo(steps[at]); },
    /** A link to Projects opened from another module: the window is sent there, then a step is made. */
    async link(next, handle) {
      route = next;
      await handle.open(next);
      steps.splice(at + 1, Infinity, route);
      at += 1;
    },
  };
}


const sidebarProject = (root, name) => root.querySelectorAll('button')
  .find((b) => (b.getAttribute('class') || '').includes('projects-nav__project') && b.textContent.includes(name));
const taskRow = (root, title) => root.querySelectorAll('li').find((li) => li.hasAttribute('data-id') && li.textContent.includes(title));
const closeButton = (root) => root.querySelectorAll('button').find((b) => (b.getAttribute('class') || '').includes('kit-head__close'));

async function mounted(start = '') {
  copy.useLocal(memoryLocal());
  stored.clear();
  Object.assign(state, {
    user: null, users: [], projects: [], archived: [], groups: [], project: null, tasks: [], offline: false,
    view: { kind: 'next' }, detailId: null, searchText: '', searchFrom: null, found: null,
  });
  const root = new FakeElement('div');
  const shell = shellWindow(start);
  const handle = await main.mount(root, shell.ctx);
  await settle();
  return { root, shell, handle };
}

/* --------------------------------- tests --------------------------------- */

test('Back and Forward walk through the projects and tasks the person opened, and add no steps of their own', async () => {
  const { root, shell, handle } = await mounted('');
  try {
    assert.deepEqual(shell.steps, ['?view=next'], 'the start writes its view over the route it was given');

    press(root, sidebarProject(root, 'Alpha'));
    await settle();
    press(root, taskRow(root, 'Survey'));
    await settle();
    press(root, sidebarProject(root, 'Beta'));
    await settle();
    assert.deepEqual(shell.steps, ['?view=next', '?project=3', '?project=3&task=31', '?project=5'], 'one step per thing opened');

    shell.back();
    await settle();
    assert.deepEqual([state.view.kind, state.view.id, state.detailId], ['project', 3, 31], 'the task, in its project');
    shell.back();
    await settle();
    assert.deepEqual([state.view.id, state.detailId], [3, null], 'its project, the task closed');
    shell.back();
    await settle();
    assert.equal(state.view.kind, 'next');
    assert.deepEqual(shell.steps, ['?view=next', '?project=3', '?project=3&task=31', '?project=5'], 'Back wrote nothing over the steps');

    shell.forward();
    shell.forward();
    await settle();
    assert.deepEqual([state.view.id, state.detailId], [3, 31], 'Forward, again');
    shell.forward();
    await settle();
    assert.deepEqual([state.view.id, state.detailId], [5, null]);
    assert.equal(shell.at, 3);
    assert.equal(shell.steps.length, 4);
  } finally {
    handle.unmount();
  }
});

test('Closing the task is a step; what Projects does by itself, a search and a link to what isn\'t there are not', async () => {
  const { root, shell, handle } = await mounted('');
  try {
    press(root, sidebarProject(root, 'Alpha'));
    await settle();
    press(root, taskRow(root, 'Survey'));
    await settle();
    // The kit's × beside the task, as its Escape and its swipe from the edge: no press of the window's on its way.
    closeButton(root).click();
    await settle();
    assert.equal(state.detailId, null);
    assert.deepEqual(shell.steps, ['?view=next', '?project=3', '?project=3&task=31', '?project=3']);

    // The task open goes (thrown away, the server answered): written over, not a step to come back to.
    press(root, taskRow(root, 'Build'));
    await settle();
    store.openDetail(null);
    await settle();
    assert.deepEqual(shell.steps.slice(3), ['?project=3', '?project=3'], 'its step says the project now');

    // A search names no place: the route stays the view it was started from, and so does the history.
    store.search('Sur');
    await settle();
    assert.equal(state.view.kind, 'search');
    store.search('');
    await settle();
    assert.equal(shell.ctx.route(), '?project=3');
    assert.equal(shell.steps.length, 5);

    // A link from another module to a project this person doesn't see: nothing opens, and the
    // window's route says what is open.
    await shell.link('?project=77', handle);
    assert.equal(shell.ctx.route(), '?project=3');
    assert.equal(state.view.id, 3);
  } finally {
    handle.unmount();
  }
});

test('Opened on a project and its task (a notice, a link, the address): nothing is a step until the person opens something', async () => {
  const { root, shell, handle } = await mounted('?project=5&task=51');
  try {
    assert.deepEqual([state.view.id, state.detailId], [5, 51]);
    assert.deepEqual(shell.steps, ['?project=5&task=51']);

    // A link to another of its projects from another module: the shell makes its step, Projects none.
    await shell.link('?project=3&task=32', handle);
    await settle();
    assert.deepEqual([state.view.id, state.detailId], [3, 32]);
    assert.deepEqual(shell.steps, ['?project=5&task=51', '?project=3&task=32']);

    press(root, sidebarProject(root, 'Beta'));
    await settle();
    assert.deepEqual(shell.steps, ['?project=5&task=51', '?project=3&task=32', '?project=5']);
    shell.back();
    await settle();
    assert.deepEqual([state.view.id, state.detailId], [3, 32], 'Back to the task the link opened');
  } finally {
    handle.unmount();
  }
});
