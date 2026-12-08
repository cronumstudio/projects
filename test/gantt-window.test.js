/**
 * The Gantt draws its calendar only where it is looked at: one task in
 * 2200 made the range 63 000 days, and every header cell, weekend band and day line of it was
 * built before anything showed (20 000 nodes, a fifth of a second). The model still spans the
 * whole range, so the scroll, the bars and the today line don't move; the header cells and the
 * weekends are asked for a stretch (headerIn, weekendsIn), and the chart draws the stretch in view
 * and a margin, again as it scrolls (gantt.js, calendar). Checked here: a stretch gives exactly the
 * cells the whole range had there, the whole range is what it always was, and the drawing follows
 * the scroll. With a small page of its own (no browser): the chart's code is the app's.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { memoryLocal } from '../public/suite/local.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');

/* A page just big enough for the chart's calendar: elements with children, styles and classes. */
function node(tag) {
  const n = {
    tagName: tag.toUpperCase(), children: [], style: { setProperty(k, v) { this[k] = v; } }, dataset: {},
    attributes: {}, listeners: {}, textContent: '', parentElement: null, isConnected: true,
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    removeEventListener() {},
    append(...kids) { for (const k of kids) { if (typeof k === 'object') k.parentElement = this; this.children.push(k); } },
    appendChild(k) { this.append(k); return k; },
    replaceChildren(...kids) { this.children = []; this.append(...kids); },
    remove() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    get firstChild() { return this.children[0] || null; },
  };
  return n;
}
globalThis.document = {
  createElement: node, createElementNS: (ns, tag) => node(tag), createTextNode: (t) => ({ textContent: t }),
  querySelector: () => null, querySelectorAll: () => [], body: node('body'),
  documentElement: node('html'), addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = memoryLocal();
const frames = [];
globalThis.requestAnimationFrame = (fn) => frames.push(fn);
const runFrames = () => { while (frames.length) frames.shift()(); };

const copy = await import('../public/js/copy.js');
copy.useLocal(memoryLocal());
const { buildModel, buildOverviewModel, headerIn, weekendsIn, ZOOMS } = await import('../public/js/gantt-model.js');
const { calendar, CALENDAR_MARGIN } = await import('../public/js/gantt.js');
const { dateFormat } = await import('../public/suite/i18n.js');

/* ---- the whole range, worked out the way it always was (gantt-model.js before 0.116.0) ---- */

const toDate = (iso) => new Date(`${iso}T12:00:00Z`);
const toIso = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = toDate(iso); d.setUTCDate(d.getUTCDate() + n); return toIso(d); };
const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000);
const isWeekend = (iso) => [0, 6].includes(toDate(iso).getUTCDay());
const toFirstOfMonth = (iso) => `${iso.slice(0, 7)}-01`;
const endOfMonth = (iso) => { const d = toDate(iso); return toIso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 12))); };
const label = (iso, options) => dateFormat({ ...options, timeZone: 'UTC' }).format(toDate(iso));

function wholeHeader(start, days, zoom, dayWidth) {
  const top = [];
  const bottom = [];
  const x = (iso) => daysBetween(start, iso) * dayWidth;
  const end = addDays(start, days - 1);
  if (zoom === 'month') {
    let cursor = toFirstOfMonth(start);
    while (cursor <= end) {
      const endOfYear = `${cursor.slice(0, 4)}-12-31`;
      const cut = endOfYear < end ? endOfYear : end;
      top.push({ label: label(cursor, { year: 'numeric' }), x: Math.max(0, x(cursor)), width: (daysBetween(cursor, cut) + 1) * dayWidth });
      cursor = addDays(cut, 1);
    }
  } else {
    let cursor = start;
    while (cursor <= end) {
      const last = endOfMonth(cursor);
      const cut = last < end ? last : end;
      top.push({ label: label(cursor, { month: 'short', year: 'numeric' }), x: x(cursor), width: (daysBetween(cursor, cut) + 1) * dayWidth });
      cursor = addDays(cut, 1);
    }
  }
  if (zoom === 'day') {
    for (let i = 0; i < days; i++) {
      const iso = addDays(start, i);
      bottom.push({ label: label(iso, { day: 'numeric' }), x: i * dayWidth, width: dayWidth, weekend: isWeekend(iso), iso });
    }
  } else if (zoom === 'week') {
    for (let i = 0; i < days; i += 7) {
      const iso = addDays(start, i);
      bottom.push({ label: label(iso, { day: 'numeric', month: 'short' }), x: i * dayWidth, width: Math.min(7, days - i) * dayWidth, weekend: false, iso });
    }
  } else {
    let cursor = toFirstOfMonth(start);
    while (cursor <= end) {
      const last = endOfMonth(cursor);
      const cut = last < end ? last : end;
      bottom.push({ label: label(cursor, { month: 'short' }), x: Math.max(0, x(cursor)), width: (daysBetween(cursor, cut) + 1) * dayWidth, weekend: false, iso: cursor });
      cursor = addDays(cut, 1);
    }
  }
  return { top, bottom };
}

function wholeWeekends(start, days, zoom, dayWidth) {
  const weekends = [];
  if (zoom === 'month') return weekends;
  for (let i = 0; i < days; i++) {
    if (!isWeekend(addDays(start, i))) continue;
    const previous = weekends[weekends.length - 1];
    if (previous && previous.until === i - 1) {
      previous.width += dayWidth;
      previous.until = i;
    } else weekends.push({ x: i * dayWidth, width: dayWidth, until: i });
  }
  return weekends;
}

// An empty stretch touches nothing.
const touching = (x0, x1) => (c) => x1 > x0 && c.x < x1 && c.x + c.width > x0;

/* ---------------------------------- projects ---------------------------------- */

const task = (id, start, end) => ({ id, depth: 0, title: `T${id}`, start_date: start, end_date: end, state: 'upcoming' });
const NORMAL = Array.from({ length: 40 }, (_, i) => task(i + 1,
  `2026-${String(1 + (i % 12)).padStart(2, '0')}-0${1 + (i % 8)}`, `2026-${String(1 + (i % 12)).padStart(2, '0')}-2${i % 8}`));
// Starts on every weekday, mid-month, and a year's turn: the cells at the range's edges.
const SHORT = [task(1, '2026-12-17', '2027-01-09')];
const ODD = [task(1, '2025-02-26', '2025-03-03'), task(2, '2028-02-27', '2028-03-01')];
const FAR = [...NORMAL, task(999, '2200-05-01', '2200-05-02')];
const TODAY = '2026-11-13';

test('the whole range is what it always was: every cell and weekend band, at every scale', () => {
  for (const [name, tasks] of [['normal', NORMAL], ['short', SHORT], ['odd', ODD], ['none', []]]) {
    for (const zoom of Object.keys(ZOOMS)) {
      for (const minWidth of [0, 1333, 2600]) {
        const m = buildModel(tasks, [], { zoom, today: TODAY, minWidth });
        assert.deepEqual(m.header, wholeHeader(m.start, m.days, zoom, m.dayWidth), `${name} ${zoom} ${minWidth}`);
        assert.deepEqual(m.weekends, wholeWeekends(m.start, m.days, zoom, m.dayWidth), `${name} ${zoom} ${minWidth}`);
      }
    }
  }
  const overview = buildOverviewModel([
    { id: 1, name: 'A', start_date: '2026-03-04', end_date: '2026-07-30', tasks: NORMAL, dependencies: [] },
    { id: 2, name: 'B', start_date: '2027-01-10', end_date: '2027-02-02' },
  ], { zoom: 'week', today: TODAY, expanded: [1] });
  assert.deepEqual(overview.header, wholeHeader(overview.start, overview.days, 'week', overview.dayWidth));
  assert.deepEqual(overview.weekends, wholeWeekends(overview.start, overview.days, 'week', overview.dayWidth));
});

test('a stretch gives exactly the cells and bands the whole range has there', () => {
  for (const [name, tasks] of [['normal', NORMAL], ['short', SHORT], ['odd', ODD], ['far', FAR]]) {
    for (const zoom of Object.keys(ZOOMS)) {
      const m = buildModel(tasks, [], { zoom, today: TODAY, minWidth: 1200 });
      const header = wholeHeader(m.start, m.days, zoom, m.dayWidth);
      const weekends = wholeWeekends(m.start, m.days, zoom, m.dayWidth);
      // Edges, a cell's own border, half a day, nothing, and past both ends.
      const stretches = [[0, m.width], [-500, 300], [m.width - 300, m.width + 900], [m.dayWidth * 7, m.dayWidth * 7 + 1],
        [m.dayWidth * 3.5, m.dayWidth * 40.25], [m.width / 2, m.width / 2 + 2200], [-900, -10], [m.width, m.width + 50], [400, 400]];
      for (let i = 0; i < 25; i++) {
        const x0 = Math.round(((i * 7919) % 1000) / 1000 * m.width) - 300;
        stretches.push([x0, x0 + 37 + ((i * 104729) % 3000)]);
      }
      for (const [x0, x1] of stretches) {
        const seen = headerIn(m, x0, x1);
        const why = `${name} ${zoom} [${x0}, ${x1})`;
        assert.deepEqual(seen.top, header.top.filter(touching(x0, x1)), `top ${why}`);
        assert.deepEqual(seen.bottom, header.bottom.filter(touching(x0, x1)), `bottom ${why}`);
        assert.deepEqual(weekendsIn(m, x0, x1), weekends.filter(touching(x0, x1)), `weekends ${why}`);
      }
    }
  }
});

test('one task in 2200 keeps the chart as wide as it was, but a stretch of it is a few cells', () => {
  const m = buildModel(FAR, [], { zoom: 'day', today: TODAY, minWidth: 1200 });
  assert.ok(m.days > 63000, `${m.days} days`);
  assert.equal(m.width, m.days * ZOOMS.day.dayWidth, 'the scroll reaches 2200 as it did');
  assert.equal(m.bars.find((b) => b.id === 999).x, daysBetween(m.start, '2200-05-01') * ZOOMS.day.dayWidth);
  const seen = headerIn(m, m.todayX - 2000, m.todayX + 2000);
  assert.ok(seen.bottom.length <= 4000 / ZOOMS.day.dayWidth + 2 && seen.top.length <= 6, `${seen.bottom.length} + ${seen.top.length}`);
  assert.ok(weekendsIn(m, m.todayX - 2000, m.todayX + 2000).length <= 20);
  // The whole range is still there for whoever reads it, worked out once.
  assert.equal(m.header.bottom.length, m.days);
  assert.equal(m.header, m.header);
});

/* ------------------------------- the drawing ------------------------------- */

const spans = (parent, cls) => parent.children.filter((c) => (c.attributes.class || '').split(' ').includes(cls));
const left = (c) => Number.parseFloat(c.style.left);

function canvasAt(scrollLeft, clientWidth) {
  return {
    scrollLeft, clientWidth, isConnected: true, listeners: {},
    addEventListener(type, fn, options) { (this.listeners[type] ||= []).push([fn, options]); },
    scroll(to) { this.scrollLeft = to; for (const [fn] of this.listeners.scroll || []) fn(); },
  };
}

test('the chart draws the stretch in view and a margin, the whole of a project that fits', () => {
  const normal = buildModel(SHORT, [], { zoom: 'week', today: TODAY, minWidth: 1200 });
  assert.ok(normal.width <= 1200 + CALENDAR_MARGIN, `${normal.width} px`);
  const all = calendar(normal, { weekends: true });
  all.follow(canvasAt(0, 1200));
  const [top, bottom] = all.header.children;
  assert.equal(all.header.style.width, `${normal.width}px`);
  assert.equal(top.children.length, normal.header.top.length, 'a project that fits: every month');
  assert.equal(bottom.children.length, normal.header.bottom.length, 'every week');
  assert.equal(spans(all.layer, 'gantt__weekend').length, normal.weekends.length);
  assert.equal(spans(all.layer, 'gantt__vline').length, normal.header.bottom.length);
  assert.equal(all.layer.attributes.class, 'gantt__days');

  const far = buildModel(FAR, [], { zoom: 'day', today: TODAY, minWidth: 1200 });
  const cal = calendar(far, { weekends: true });
  const view = Math.max(0, far.todayX - 400);
  const canvas = canvasAt(view, 1200);
  cal.follow(canvas);
  const [ftop, fbottom] = cal.header.children;
  const nodes = () => ftop.children.length + fbottom.children.length + cal.layer.children.length;
  assert.equal(cal.header.style.width, `${far.width}px`, 'the header keeps the whole width');
  const x0 = view - 1200;
  const x1 = view + 1200 + 1200;
  assert.deepEqual(fbottom.children.map(left), far.header.bottom.filter(touching(x0, x1)).map((c) => c.x));
  assert.deepEqual(ftop.children.map((c) => c.children[0].textContent), far.header.top.filter(touching(x0, x1)).map((c) => c.label));
  assert.deepEqual(spans(cal.layer, 'gantt__weekend').map(left), far.weekends.filter(touching(x0, x1)).map((w) => w.x));
  assert.ok(nodes() < 400, `${nodes()} nodes, not ${far.header.top.length + far.header.bottom.length * 2 + far.weekends.length}`);
  // The weekends go under the day lines, as they did.
  const kinds = cal.layer.children.map((c) => c.attributes.class);
  assert.ok(kinds.lastIndexOf('gantt__weekend') < kinds.indexOf('gantt__vline'));
  assert.deepEqual(canvas.listeners.scroll.map(([, o]) => o), [{ passive: true }]);

  // A scroll within the margin draws nothing again; past it, the next frame draws where it went.
  const before = fbottom.children;
  canvas.scroll(view + 200);
  runFrames();
  assert.equal(fbottom.children, before, 'still drawn: nothing done');
  const there = Math.round(far.width * 0.7);
  canvas.scroll(there);
  canvas.scroll(there + 10);
  assert.equal(frames.length, 1, 'one frame for any number of scrolls');
  runFrames();
  const y0 = there + 10 - 1200;
  const y1 = there + 10 + 1200 + 1200;
  assert.deepEqual(fbottom.children.map(left), far.header.bottom.filter(touching(y0, y1)).map((c) => c.x));
  assert.ok(fbottom.children.some((c) => left(c) <= there) && fbottom.children.some((c) => left(c) >= there + 1200),
    'every column in view has its cell');
  assert.deepEqual(spans(cal.layer, 'gantt__vline').map(left), fbottom.children.map(left), 'and its line');

  // Weekends switched off draw none, as before.
  const plain = calendar(far, { weekends: false });
  plain.follow(canvasAt(view, 1200));
  assert.equal(spans(plain.layer, 'gantt__weekend').length, 0);
  assert.ok(CALENDAR_MARGIN > 0);
});

test('the chart and the overview draw their calendar this way, and nothing goes through the whole range', () => {
  const gantt = read('public', 'js', 'gantt.js');
  const overview = read('public', 'js', 'overview.js');
  for (const [name, code] of [['gantt.js', gantt.slice(gantt.indexOf('export function renderGantt'), gantt.indexOf('export function ganttFrame'))],
    ['overview.js', overview.slice(overview.indexOf('export function renderOverview'), overview.indexOf('/* ---------------------------------- pieces'))]]) {
    assert.match(code, /const cal = calendar\(model\);/, name);
    assert.match(code, /body\.append\(cal\.layer\);/, name);
    assert.match(code, /dates\.append\(cal\.header\);/, name);
    assert.ok(code.indexOf('cal.follow(canvas)') > code.indexOf('settle(model.width)'), `${name}: drawn where the canvas was put`);
    assert.doesNotMatch(code, /model\.(header|weekends)\b/, name);
  }
  assert.match(read('public', 'css', 'styles.css'), /\.gantt__days \{ display: contents; \}/);
});
