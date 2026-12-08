/**
 * The Gantt drawn for real, in the kit's fake DOM with the few pieces of a page it lacks, and the
 * pointer played by hand as a browser delivers it: down at what is under it, then at whatever has
 * the capture; a finger's capture starting on what it touched; a capture taken over announcing its
 * loss to the old holder, which bubbles, before the next event:
 *
 * - a link pulled from a handle and let go over nothing left the bar picked up, so
 *   hovering it moved it and a later pointerup saved dates; and with a finger, the link's carrying
 *   ended halfway, as did a bar held on its done part.
 * - another project opened in the Gantt kept the last one's scroll, and the
 *   overview went back to today on every drawing. Now both go back to the same day, and a view
 *   opened or a new scale starts at today.
 * - the label with the date, in a window of Cronum Work, is placed in the window's
 *   pixels and kept inside it.
 * - the open task's row is marked in place when another one opens.
 * - one arrow layer for both charts, and the kit's hold.
 *
 * The network is answered here; the texts are their keys (no catalog loads). What only a browser
 * shows —the label's look, a real phone's hold— is not here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installFakeDom, FakeElement, FakeEventTarget } from '../server/suite/test/fake-dom.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');

/* ------------------------------- the page -------------------------------- */

const document = installFakeDom();
document.visibilityState = 'visible';
document.dispatchEvent = (event) => {
  for (const fn of [...(document.listeners[event.type] || [])]) fn(event);
  return true;
};
/** What `elementFromPoint` finds: set by each gesture, where it lets go. */
let atPoint = null;
document.elementFromPoint = () => atPoint;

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
FakeElement.prototype.querySelector = function querySelector(selector) { return this.querySelectorAll(selector)[0] || null; };
// A style that takes custom properties (`--indent`), as the kit's el() writes them.
Object.defineProperty(FakeElement.prototype, 'style', {
  get() { return (this._style ||= { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; } }); },
  set(value) { this._style = value; },
});
Object.defineProperty(FakeElement.prototype, 'isConnected', {
  get() {
    for (let at = this; at; at = at.parentNode) if (at === document.body) return true;
    return false;
  },
});
/** How wide the chart's canvas is on the screen; 0 is a canvas drawn out of sight. */
let canvasWidth = 900;
Object.defineProperty(FakeElement.prototype, 'clientWidth', {
  get() { return this.classList.contains('gantt__canvas') ? canvasWidth : 0; },
});
Object.defineProperty(FakeElement.prototype, 'offsetWidth', { get() { return 120; } });
Object.defineProperty(FakeElement.prototype, 'offsetHeight', { get() { return 40; } });
/**
 * An element's box on the screen: what the test gave it (`box`), else nothing. The drag's label is
 * `position: fixed` from its corner (styles.css): where it lands is the corner of the box that
 * holds fixed things —the screen, or a window's body with `contain`— moved by its translate.
 */
FakeElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
  if (this.classList.contains('drag-notice')) {
    const holder = this.parentNode?.containsFixed ? this.parentNode.box : { left: 0, top: 0 };
    const [, x = 0, y = 0] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(this.style.transform || '') || [];
    const left = holder.left + Number(x);
    const top = holder.top + Number(y);
    return { left, top, right: left + 120, bottom: top + 40, width: 120, height: 40 };
  }
  return this.box || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
};

/* ----------------------------- the pointer ------------------------------- */

// Who holds each pointer, and who asked to: as the Pointer Events spec, the change happens before
// the next event, the old holder told first (lostpointercapture, which bubbles).
const holders = new Map();
const asked = new Map();
FakeElement.prototype.setPointerCapture = function setPointerCapture(id) { asked.set(id, this); };
FakeElement.prototype.releasePointerCapture = function releasePointerCapture(id) {
  if (asked.get(id) === this || holders.get(id) === this) asked.set(id, null);
};

/** An event at `target`, through its parents, then the document and the window, as it bubbles. */
function fire(target, type, props = {}) {
  const ev = {
    type, target, button: 0, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: 0, clientY: 0,
    ...props,
    defaultPrevented: false,
    stopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.stopped = true; },
  };
  const path = [];
  for (let at = target; at; at = at.parentNode) path.push(at);
  path.push(document, window);
  for (const node of path) {
    ev.currentTarget = node;
    for (const fn of [...(node.listeners?.[type] || [])]) fn(ev);
    if (ev.stopped) break;
  }
  return ev;
}

function passCapture(id, props) {
  if (!asked.has(id)) return;
  const next = asked.get(id);
  asked.delete(id);
  const now = holders.get(id) || null;
  if (next === now) return;
  if (now) fire(now, 'lostpointercapture', { ...props, pointerId: id });
  if (next) {
    holders.set(id, next);
    fire(next, 'gotpointercapture', { ...props, pointerId: id });
  } else holders.delete(id);
}

/** The browser delivering a pointer event, `under` being what is under the pointer. */
function pointer(type, under, props = {}) {
  const id = props.pointerId ?? 1;
  const all = { pointerId: id, buttons: type === 'pointerup' ? 0 : 1, ...props };
  passCapture(id, all);
  // A finger is held by what it touched, from before its pointerdown is heard.
  if (type === 'pointerdown' && all.pointerType === 'touch') holders.set(id, under);
  const ev = fire(holders.get(id) || under, type, all);
  if (type === 'pointerup' || type === 'pointercancel') {
    passCapture(id, all);
    const held = holders.get(id);
    holders.delete(id);
    if (held) fire(held, 'lostpointercapture', all);
  }
  return ev;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A frame of the page, and whatever the store's answers set going. */
const frame = () => wait(20);

/* ------------------------------ the rest of a page ------------------------------ */

globalThis.window = new FakeEventTarget();
window.innerWidth = 1200;
window.innerHeight = 800;
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.CustomEvent = class CustomEvent { constructor(type, options) { this.type = type; this.detail = options?.detail; } };
/** The canvases waiting to be shown (gantt.js keepScroll), and a way to show them. */
const watching = [];
globalThis.ResizeObserver = class ResizeObserver {
  constructor(fn) { this.fn = fn; this.targets = new Set(); watching.push(this); }
  observe(target) { this.targets.add(target); }
  unobserve(target) { this.targets.delete(target); }
  disconnect() { this.targets.clear(); }
};
globalThis.getComputedStyle = () => ({ display: 'block', overflowY: 'visible', getPropertyValue: () => '' });
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
const kept = new Map();
globalThis.localStorage = {
  getItem: (key) => (kept.has(key) ? kept.get(key) : null),
  setItem: (key, value) => kept.set(key, String(value)),
  removeItem: (key) => kept.delete(key),
};
Object.defineProperty(globalThis, 'navigator', { configurable: true, get: () => ({ onLine: true, vibrate: () => true }) });

/* ------------------------------- the server ------------------------------ */

/** Every change sent: what a drop or a link really wrote. */
const sent = [];
globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
  const where = String(url);
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) });
  if (method !== 'GET') sent.push({ method, path: where, body: body ? JSON.parse(body) : null });
  if (method === 'PATCH') return json(200, { id: Number(where.split('/').pop()), ...JSON.parse(body) });
  // As the server answers now: the project too, as reading it gives it.
  const view = { project: state.project, tasks: state.tasks, dependencies: state.dependencies };
  if (method === 'POST' && where.endsWith('/dependencies')) return json(200, { dependency: { id: 99 }, ...view });
  if (method === 'GET' && /\/api\/projects\/\d+\/tasks$/.test(where)) return json(200, view);
  return json(404, { error: 'not_found' });
};

const { addDays, daysBetween, ZOOMS } = await import('../public/js/gantt-model.js');
const store = await import('../public/js/store.js');
const sync = await import('../public/js/sync.js');
sync.openSync({});
sync.syncReady();
const { state } = store;
const gantt = await import('../public/js/gantt.js');
const views = await import('../public/js/views.js');
const { floatingNotice, noticeAt, today } = await import('../public/js/util.js');
const { placeIn, placeOut } = await import('../public/js/place.js');

const main = document.createElement('div');
main.setAttribute('data-part', 'main');
document.body.append(main);
document.body.box = { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 };
// The store's notices draw the view again, as main.js does.
store.subscribe((zones) => { if (zones.has('main')) views.renderMain(); });

/* ------------------------------ the projects ----------------------------- */

const TODAY = today();
const on = (days) => addDays(TODAY, days);
const DAY = ZOOMS.day.dayWidth;
const PROJECTS = [1, 2].map((id) => ({
  id, name: `P${id}`, my_role: 'owner', is_mine: true, owner_id: 1, members: [], progress: 0, done_count: 0, total: 3,
}));
const task = (id, projectId, start, end, extra = {}) => ({
  id, project_id: projectId, depth: 0, title: `T${id}`, start_date: start, end_date: end,
  state: 'upcoming', status: 'todo', progress: 0, has_children: false, ...extra,
});
const TASKS = {
  1: () => [
    task(11, 1, on(-40), on(-10), { progress: 50, state: 'in_progress' }),
    task(12, 1, on(-5), on(20)),
    task(13, 1, on(25), on(60)),
  ],
  // Another calendar: it starts five months before today.
  2: () => [task(21, 2, on(-150), on(-120)), task(22, 2, on(-20), on(10))],
};

/** Project `id` open in the Gantt, by days, drawn. */
function open(id, tasks = TASKS[id]()) {
  kept.set('projects.project-view', 'gantt');
  kept.set('projects.gantt.zoom', 'day');
  Object.assign(state, {
    user: { id: 1 }, users: [], projects: PROJECTS, archived: [], groups: [], offline: false, waiting: false, loading: false,
    view: { kind: 'project', id }, project: PROJECTS[id - 1], tasks, dependencies: [], detailId: null, unavailable: null,
  });
  views.renderMain();
}

const canvas = () => main.querySelector('.gantt__canvas');
const chartBody = () => main.querySelector('.gantt__body');
const barOf = (id) => {
  const node = main.querySelector(`[data-task="${id}"]`);
  // On the screen where it is drawn: the chart's body at the screen's corner, as `pointOf` measures.
  const left = parseFloat(node.style.left);
  const top = parseFloat(node.style.top);
  node.box = { left, top, right: left + parseFloat(node.style.width), bottom: top + parseFloat(node.style.height) };
  node.box.width = node.box.right - left;
  node.box.height = node.box.bottom - top;
  return node;
};
const todayScroll = (model) => Math.max(0, daysBetween(model.start, TODAY) * DAY - canvasWidth / 3);
// The calendar's first day, from where today is drawn: a calendar drawn only where it is seen
// doesn't have its first cell at the start.
const startOfChart = () => addDays(TODAY, -Math.round(todayX() / DAY));
const todayX = () => parseFloat(main.querySelector('.gantt__today').style.left);
const carried = () => document.documentElement.hasAttribute('data-kit-dragging');

test.beforeEach(() => {
  sent.length = 0;
  atPoint = null;
  holders.clear();
  asked.clear();
  canvasWidth = 900;
});

/* ----------------------- a link let go over nothing ---------------------- */

test('A link let go over nothing leaves its bar as it was: hovering moves nothing, and a later pointerup saves nothing', async () => {
  open(1);
  chartBody().box = { left: 0, top: 0, right: 5000, bottom: 400 };
  canvas().box = { left: 0, top: 0, right: 900, bottom: 400 };
  const bar = barOf(12);
  const { end_date: before } = state.tasks[1];
  const y = bar.box.top + bar.box.height / 2;

  pointer('pointerdown', bar.querySelector('.gantt__handle--end'), { clientX: bar.box.right, clientY: y });
  assert.equal(bar.classList.contains('is-dragging'), false, 'the press on the handle is the link\'s alone');
  assert.ok(chartBody().classList.contains('is-linking'));
  assert.ok(carried());
  pointer('pointermove', chartBody(), { clientX: bar.box.right + 140, clientY: y + 90 });
  atPoint = chartBody();
  pointer('pointerup', chartBody(), { clientX: bar.box.right + 140, clientY: y + 90 });
  assert.equal(main.querySelector('.gantt__rubber-band'), null);
  assert.equal(chartBody().classList.contains('is-linking'), false);
  assert.equal(carried(), false);

  // Then, no button pressed, the mouse over the bar; and a pointerup landing on it, the end of a
  // pan that began elsewhere.
  pointer('pointermove', bar, { clientX: bar.box.left + 300, clientY: y, buttons: 0 });
  await frame();
  assert.equal(bar.style.translate || '', '', 'not stretched nor moved');
  assert.equal(document.body.querySelector('.drag-notice'), null, 'no date label');
  pointer('pointerup', bar, { clientX: bar.box.left + 300, clientY: y });
  await frame();
  assert.deepEqual(sent, [], 'nothing written');
  assert.equal(state.tasks[1].end_date, before);
});

test('With a finger, a tap on a handle opens its task, a hold pulls a link, and its bar stays put', async () => {
  open(1);
  chartBody().box = { left: 0, top: 0, right: 5000, bottom: 400 };
  canvas().box = { left: 0, top: 0, right: 900, bottom: 400 };
  const bar = barOf(12);
  const target = barOf(13);
  const handle = bar.querySelector('.gantt__handle--end');
  const y = bar.box.top + bar.box.height / 2;
  const finger = { pointerType: 'touch', clientX: bar.box.right + 22, clientY: y };

  pointer('pointerdown', handle, { ...finger, pointerId: 5 });
  pointer('pointerup', handle, { ...finger, pointerId: 5 });
  assert.equal(state.detailId, 12, 'a tap opens the task');
  assert.equal(carried(), false);

  pointer('pointerdown', handle, { ...finger, pointerId: 6 });
  await wait(450);
  assert.ok(chartBody().classList.contains('is-linking'), 'held, it pulls a link');
  assert.equal(bar.classList.contains('is-dragging'), false, 'and only a link');
  // The finger moves: the body takes the capture from the handle, whose loss bubbles up.
  pointer('pointermove', handle, { ...finger, pointerId: 6, clientX: finger.clientX + 30 });
  assert.ok(chartBody().classList.contains('is-linking'), 'the handle\'s loss doesn\'t end the link');
  assert.ok(carried(), 'and the view still waits for it to end');
  atPoint = target;
  pointer('pointerup', handle, { ...finger, pointerId: 6, clientX: target.box.left + 40, clientY: target.box.top + 4 });
  await frame();
  assert.deepEqual(sent.map((s) => [s.method, s.path, s.body?.predecessor_id, s.body?.successor_id, s.body?.type]),
    [['POST', '/api/projects/1/dependencies', 12, 13, 'FS']]);
  assert.equal(main.querySelector('.gantt__rubber-band'), null);
  assert.equal(carried(), false);
});

test('A finger held on the done part of a bar picks it up, and the bar taking the finger doesn\'t drop it', async () => {
  open(1);
  const bar = barOf(11);
  const done = bar.querySelector('.gantt__progress');
  assert.ok(done, 'half done: the solid part is drawn');
  const x0 = bar.box.left + 100;
  const finger = { pointerType: 'touch', pointerId: 7, clientY: bar.box.top + 4 };

  pointer('pointerdown', done, { ...finger, clientX: x0 });
  await wait(450);
  assert.ok(bar.classList.contains('is-dragging'));
  pointer('pointermove', done, { ...finger, clientX: x0 + 3 * DAY });
  await frame();
  assert.ok(bar.classList.contains('is-dragging'), 'still carried after the capture passed to the bar');
  assert.equal(bar.style.translate, `${3 * DAY}px 0`);
  pointer('pointerup', done, { ...finger, clientX: x0 + 3 * DAY });
  await frame();
  assert.deepEqual(sent.map((s) => [s.method, s.path, s.body]),
    [['PATCH', '/api/tasks/11', { start_date: on(-37), end_date: on(-7) }]]);
});

/* ------------------------------ scroll kept ------------------------------ */

test('Another project opened in the Gantt starts at today, and a drawing of the same one goes back to the same day', () => {
  // As after Projects is mounted again: no view drawn yet.
  views.forgetViews();
  open(1);
  const startA = startOfChart();
  assert.equal(canvas().scrollLeft, Math.max(0, daysBetween(startA, TODAY) * DAY - 300), 'opened at today');
  canvas().scrollLeft = 1234;
  canvas().dispatch('scroll');
  views.renderMain();
  assert.equal(canvas().scrollLeft, 1234, 'drawn again, it stays where it was');

  open(2);
  const startB = startOfChart();
  assert.notEqual(startB, startA, 'a calendar of other dates');
  assert.equal(canvas().scrollLeft, daysBetween(startB, TODAY) * DAY - 300, 'at today, not at the last project\'s pixels');

  // A task moved two weeks before the first: the calendar starts earlier, the chart shows the same day.
  canvas().scrollLeft = 500;
  canvas().dispatch('scroll');
  const leftDay = addDays(startB, 500 / DAY);
  state.tasks = [task(20, 2, addDays(startB, -4), addDays(startB, 3)), ...state.tasks];
  views.renderMain();
  const moved = startOfChart();
  assert.ok(moved < startB, `${moved} < ${startB}`);
  assert.equal(addDays(moved, canvas().scrollLeft / DAY), leftDay);
});

test('A chart drawn out of sight is drawn again once it shows, where it was', async () => {
  open(1);
  canvas().scrollLeft = 680;
  canvas().dispatch('scroll');
  // On a phone the task's screen covers the chart, and a change made there draws it unseen.
  canvasWidth = 0;
  views.renderMain();
  const unseen = canvas();
  assert.equal(unseen.scrollLeft ?? 0, 0);
  const watches = watching.filter((w) => w.targets.has(unseen));
  assert.ok(watches.length, 'it waits to be shown');
  canvasWidth = 900;
  // Shown, the browser tells every observer of its size.
  for (const watch of watches) watch.fn([{ contentRect: { width: 900 } }]);
  assert.notEqual(canvas(), unseen, 'drawn again');
  assert.equal(canvas().scrollLeft, 680, 'where the person left it');
});

test('Every project at once keeps where it was when a project is expanded, and starts at today with a new scale', () => {
  kept.set('projects.gantt.zoom', 'week');
  kept.delete('projects.overview.expanded');
  Object.assign(state, {
    view: { kind: 'overview' }, project: null, tasks: [], detailId: null,
    overview: PROJECTS.map((p) => ({
      ...p, actual_start: TASKS[p.id]()[0].start_date, actual_end: TASKS[p.id]().at(-1).end_date,
      tasks: TASKS[p.id](), dependencies: [],
    })),
  });
  views.renderMain();
  const week = ZOOMS.week.dayWidth;
  const first = startOfOverview();
  assert.equal(canvas().scrollLeft, Math.max(0, daysBetween(first, TODAY) * week - 300), 'opened at today');
  canvas().scrollLeft = 777;
  canvas().dispatch('scroll');

  click(main.querySelector('.overview__toggle'));
  assert.ok(main.querySelector('.gantt__row--nested'), 'expanded');
  assert.equal(canvas().scrollLeft, 777, 'expanding it didn\'t take the person back to today');

  click([...main.querySelectorAll('.zoom .kit-chip')].find((chip) => chip.textContent === 'fields.days'));
  assert.equal(canvas().scrollLeft, Math.max(0, daysBetween(startOfOverview(), TODAY) * DAY - 300), 'a new scale: today');
});

function startOfOverview() {
  const width = ZOOMS[kept.get('projects.gantt.zoom')].dayWidth;
  return addDays(TODAY, -Math.round(todayX() / width));
}
function click(node) { for (const fn of [...(node.listeners.click || [])]) fn({ type: 'click', target: node, currentTarget: node, stopPropagation() {}, preventDefault() {} }); }

/* ---------------------------- the date label ---------------------------- */

test('The date label is placed beside the pointer within its window, on its own as before', () => {
  const ev = { clientX: 500, clientY: 300 };
  // On its own: the screen's pixels, kept 8 px inside the screen.
  assert.deepEqual(noticeAt({ x: 500, y: 300 }, { width: 120, height: 40 }), { x: 516, y: 320 });
  assert.deepEqual(noticeAt({ x: 1190, y: 790 }, { width: 120, height: 40 }), { x: 1072, y: 752 });
  // In a window 300 px from the screen's left and 60 from its top, 600 × 700.
  const room = { left: 300, top: 60, right: 900, bottom: 760 };
  assert.deepEqual(noticeAt({ x: 500, y: 300 }, { width: 120, height: 40 }, room, { x: 300, y: 60 }), { x: 216, y: 260 });
  assert.deepEqual(noticeAt({ x: 890, y: 750 }, { width: 120, height: 40 }, room, { x: 300, y: 60 }), { x: 472, y: 652 });

  const alone = floatingNotice();
  alone.show(ev, 'Mon 3 Mar', 'until Fri 7 Mar');
  alone.measure();
  alone.follow(ev);
  const node = document.body.querySelector('.drag-notice');
  assert.equal(node.style.transform, 'translate(516px, 320px)');
  alone.remove();

  // In Cronum Work: Projects in the window on the right, whose body holds what is fixed in it.
  const win = document.createElement('div');
  win.containsFixed = true;
  win.box = { left: 600, top: 60, right: 1200, bottom: 800, width: 600, height: 740 };
  document.body.append(win);
  placeIn(win, { embedded: true, module: 'projects', route: () => '', navigate() {}, onRoute() {}, signal: new AbortController().signal });
  try {
    const inWindow = floatingNotice();
    const at = { clientX: 700, clientY: 200 };
    inWindow.show(at, 'Mon 3 Mar');
    inWindow.measure();
    inWindow.follow(at);
    const label = win.querySelector('.drag-notice');
    const box = label.getBoundingClientRect();
    assert.deepEqual([box.left, box.top], [716, 220], 'beside the pointer, not 600 px to its right');
    // Near the window's right edge it stays inside the window, which cuts off what goes past it.
    inWindow.follow({ clientX: 1190, clientY: 200 });
    const edge = label.getBoundingClientRect();
    assert.ok(edge.right <= 1200 - 8 && edge.left >= 600, JSON.stringify(edge));
    inWindow.remove();
  } finally {
    placeOut();
    win.remove();
  }
});

/* ------------------------- the open task's row ------------------------- */

test('Opening another task moves the mark of the open one, without drawing the chart again', () => {
  open(1);
  const rows = () => [...main.querySelectorAll('.gantt__row')];
  const marked = () => rows().filter((row) => row.classList.contains('is-open')).map((row) => row.dataset.id);
  const drawn = canvas();
  store.openDetail(12);
  views.markOpenRow();
  assert.deepEqual(marked(), ['12']);
  store.openDetail(13);
  views.markOpenRow();
  assert.deepEqual(marked(), ['13']);
  store.openDetail(null);
  views.markOpenRow();
  assert.deepEqual(marked(), []);
  assert.equal(canvas(), drawn, 'the same chart');
  // main.js marks it whenever the detail is drawn.
  assert.match(read('public', 'js', 'main.js'), /showTaskScreen\(state\.detailId != null\);\s*\/\/[^\n]*\n\s*markOpenRow\(\);/);
});

/* ----------------------------- the arrows ----------------------------- */

test('One arrow layer for both charts, and the kit\'s hold', () => {
  const svg = gantt.arrowLayer({
    width: 300, height: 90,
    arrows: [{ id: 1, d: 'M0,15 H40', offsetX: 0, offsetY: 30 }, { id: 2, d: 'M0,15 H20', critical: true }],
  });
  const [defs, moved, still] = svg.children;
  assert.equal(defs.tagName, 'DEFS');
  assert.equal(moved.tagName, 'G');
  assert.equal(moved.getAttribute('transform'), 'translate(0,30)');
  assert.equal(moved.children[0].getAttribute('marker-end'), 'url(#arrowhead)');
  assert.equal(still.tagName, 'PATH');
  assert.equal(still.dataset.dep, '2');
  assert.equal(still.getAttribute('marker-end'), 'url(#arrowhead-critical)');

  const overview = read('public', 'js', 'overview.js');
  assert.doesNotMatch(overview, /function arrowLayer|createElementNS/);
  const chart = read('public', 'js', 'gantt.js');
  assert.match(chart, /import \{ HOLD_MS, SLOP \} from '\.\.\/suite\/drag\.js';/);
  assert.doesNotMatch(chart, /const (HOLD_MS|SLOP) =/);
});
