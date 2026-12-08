/**
 * The routes of the Gantt's link arrows, read back from their paths: whatever the link's type,
 * the gap or overlap between the two bars, the scale and the row height, an arrow reaches the
 * bar it goes into from outside, along a straight last stretch that ends at the bar's edge, and
 * its turns are rounded.
 *
 * Two chained tasks (the successor starting the day after the predecessor ends) used to get an
 * arrow that went down past the joint and came back left along the successor's row: the line
 * and its head ran inside the successor's bar.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, linkPath, ZOOMS, ROW_HEIGHTS, addDays } from '../public/js/gantt-model.js';

/**
 * A path as its straight stretches, [{ from, to }], and its turns, [{ at, size }]: M, H and V
 * draw stretches; a Q is a rounded turn from where the pen is to its end point, round its
 * control point.
 */
function readPath(d) {
  const tokens = d.trim().split(/\s+/);
  const stretches = [];
  const turns = [];
  let pen = null;
  const pair = (text) => text.split(',').map(Number);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const command = token[0];
    const rest = token.slice(1);
    if (command === 'M') {
      const [x, y] = pair(rest);
      pen = { x, y };
    } else if (command === 'H' || command === 'V') {
      const to = command === 'H' ? { x: Number(rest), y: pen.y } : { x: pen.x, y: Number(rest) };
      stretches.push({ from: pen, to });
      pen = to;
    } else if (command === 'Q') {
      const [cx, cy] = pair(rest);
      const [x, y] = pair(tokens[++i]);
      const size = Math.max(Math.abs(cx - pen.x), Math.abs(cy - pen.y));
      turns.push({ at: { x: cx, y: cy }, size, end: { x, y } });
      pen = { x, y };
    } else {
      throw new Error(`unexpected command in ${d}`);
    }
  }
  return { stretches, turns, end: pen };
}

const ENTRY = { FS: 'start', SS: 'start', FF: 'end', SF: 'end' };
const EXIT = { FS: 'end', SS: 'start', FF: 'end', SF: 'start' };
const edge = (bar, side) => (side === 'start' ? bar.x : bar.x + bar.width);

/** Asserts how an arrow of `type` from bar `a` to bar `b` is drawn; `label` names the case. */
function assertRoute(type, a, b, rowHeight, label) {
  const d = linkPath(type, a, b, rowHeight);
  const { stretches, turns, end } = readPath(d);
  const where = `${label}: ${d}`;
  const last = stretches.at(-1);
  const into = edge(b, ENTRY[type]);

  assert.equal(d.split(' ')[0], `M${edge(a, EXIT[type])},${a.centerY}`, `leaves its bar's edge (${where})`);
  assert.deepEqual(end, { x: into, y: b.centerY }, `ends at the edge it goes into (${where})`);
  assert.equal(last.from.y, last.to.y, `the last stretch is horizontal (${where})`);
  // From outside: from the left into a start, from the right into an end.
  if (ENTRY[type] === 'start') assert.ok(last.from.x < into, `comes into the start from its left (${where})`);
  else assert.ok(last.from.x > into, `comes into the end from its right (${where})`);
  // Long enough for the arrowhead to sit on a straight line after the last turn.
  assert.ok(Math.abs(last.to.x - last.from.x) >= 10, `a straight end for the head (${where})`);

  // Nothing runs along the inside of either bar on its row.
  for (const { from, to } of stretches) {
    for (const bar of [a, b]) {
      if (from.y !== bar.centerY || to.y !== bar.centerY) continue;
      const lo = Math.min(from.x, to.x);
      const hi = Math.max(from.x, to.x);
      assert.ok(hi <= bar.x || lo >= bar.x + bar.width, `no stretch inside a bar (${where})`);
    }
  }

  assert.ok(turns.length >= 1, `turns at least once (${where})`);
  for (const turn of turns) {
    assert.ok(turn.size > 0 && turn.size <= 6, `a turn rounded by a small radius (${where})`);
  }
  // Out of its own bar before it turns, and no two turns a pixel or so apart: two bars two days
  // apart in weeks drew a one-pixel kink.
  const start = { x: edge(a, EXIT[type]), y: a.centerY };
  const apart = (p, q) => Math.abs(p.x - q.x) + Math.abs(p.y - q.y);
  assert.ok(apart(start, turns[0].at) >= 6, `out of its bar before turning (${where})`);
  for (let i = 1; i < turns.length; i++) {
    assert.ok(apart(turns[i - 1].at, turns[i].at) >= 10, `no kink between two turns (${where})`);
  }
  return d;
}

const ROWS = Object.keys(ROW_HEIGHTS);
const SCALES = Object.keys(ZOOMS);

/** Two tasks one under the other, as the model draws them. */
function chart(first, second, type, zoom, rowHeight) {
  const tasks = [
    { id: 1, depth: 0, title: 'Build the site', ...first, progress: 0, state: 'upcoming' },
    { id: 2, depth: 0, title: 'Online orders', ...second, progress: 0, state: 'upcoming' },
  ];
  const deps = [{ id: 1, predecessor_id: 1, successor_id: 2, type, lag_days: 0 }];
  return buildModel(tasks, deps, { zoom, rowHeight, today: '2026-11-20' });
}

test('chained tasks: the arrow goes round and comes into the successor from its left', () => {
  for (const zoom of SCALES) {
    for (const rows of ROWS) {
      const model = chart(
        { start_date: '2026-11-22', end_date: '2026-12-03' },
        { start_date: '2026-12-04', end_date: '2026-12-05' },
        'FS', zoom, rows,
      );
      const [a, b] = model.bars;
      assert.equal(a.x + a.width, b.x, 'the successor starts where the predecessor ends');
      const d = assertRoute('FS', a, b, model.rowHeight, `${zoom}/${rows}`);
      const { stretches } = readPath(d);
      // Out of the predecessor's end, down to the gap between the rows, back left of the
      // successor's start, down to its row and in.
      const verticals = stretches.filter((s) => s.from.x === s.to.x && s.from.y !== s.to.y);
      assert.equal(verticals.length, 2, `two stretches down (${zoom}/${rows}: ${d})`);
      assert.ok(verticals[0].from.x > a.x + a.width, `the first goes down past the joint (${d})`);
      assert.ok(verticals[1].from.x < b.x, `the second, left of the successor's start (${d})`);
    }
  }
});

test('every link type comes in from outside, with any gap, overlap or lag', () => {
  for (const zoom of SCALES) {
    for (const rows of ROWS) {
      for (const type of ['FS', 'SS', 'FF', 'SF']) {
        // The successor's start, from well before the predecessor to well after it, which is
        // what a lead or a lag does to it; and the successor above the predecessor too.
        for (let shift = -12; shift <= 12; shift++) {
          for (const above of [false, true]) {
            const first = { start_date: '2026-11-22', end_date: '2026-12-03' };
            const start = addDays('2026-12-04', shift);
            const second = { start_date: start, end_date: addDays(start, 1) };
            const model = above
              ? chart(second, first, type, zoom, rows)
              : chart(first, second, type, zoom, rows);
            const [top, bottom] = model.bars;
            const [a, b] = above ? [bottom, top] : [top, bottom];
            assertRoute(type, a, b, model.rowHeight, `${type} ${zoom}/${rows} shift ${shift}${above ? ' above' : ''}`);
          }
        }
      }
    }
  }
});

test('milestones and rows far apart are routed the same way', () => {
  const tasks = [
    { id: 1, depth: 0, title: 'Design', start_date: '2026-11-22', end_date: '2026-12-03' },
    { id: 2, depth: 0, title: 'Copy', start_date: '2026-11-25', end_date: '2026-11-28' },
    { id: 3, depth: 0, title: 'Photos', start_date: '2026-11-25', end_date: '2026-11-28' },
    { id: 4, depth: 0, title: 'Launch', start_date: '2026-12-04', end_date: '2026-12-04', is_milestone: true },
  ];
  const deps = [{ id: 1, predecessor_id: 1, successor_id: 4, type: 'FS', lag_days: 0 }];
  for (const zoom of SCALES) {
    const model = buildModel(tasks, deps, { zoom, today: '2026-11-20' });
    const byId = new Map(model.bars.map((bar) => [bar.id, bar]));
    assertRoute('FS', byId.get(1), byId.get(4), model.rowHeight, `milestone ${zoom}`);
  }
});

/* ------------------------- arrows laid out together ------------------------- */
// A chart's arrows keep apart: none goes over a bar it can go round, and none runs along another
// one (two arrows on one line made it hard to tell where each came from and went).

/** Where two straight stretches run along each other, closer than a pixel. */
function together(s, t) {
  const vertical = (u) => u.from.x === u.to.x;
  if (vertical(s) !== vertical(t)) return 0;
  const [p, q] = vertical(s) ? ['x', 'y'] : ['y', 'x'];
  if (Math.abs(s.from[p] - t.from[p]) >= 1) return 0;
  const lo = Math.max(Math.min(s.from[q], s.to[q]), Math.min(t.from[q], t.to[q]));
  const hi = Math.min(Math.max(s.from[q], s.to[q]), Math.max(t.from[q], t.to[q]));
  return Math.max(0, hi - lo);
}

/** Whether straight stretch `s` goes over `bar`. */
function over(s, bar) {
  const x0 = Math.min(s.from.x, s.to.x);
  const x1 = Math.max(s.from.x, s.to.x);
  const y0 = Math.min(s.from.y, s.to.y);
  const y1 = Math.max(s.from.y, s.to.y);
  return x0 < bar.x + bar.width && x1 > bar.x && y0 < bar.y + bar.height && y1 > bar.y;
}

function assertApart(model, label) {
  const byId = new Map(model.bars.map((bar) => [bar.id, bar]));
  const read = model.arrows.map((arrow) => ({ arrow, ...readPath(arrow.d) }));
  for (const { arrow, stretches } of read) {
    const own = [byId.get(arrow.predecessor_id), byId.get(arrow.successor_id)];
    stretches.forEach((s, i) => {
      for (const bar of model.bars) {
        // The first stretch starts at its bar's edge and the last ends at the other's.
        if ((i === 0 && bar === own[0]) || (i === stretches.length - 1 && bar === own[1])) continue;
        assert.ok(!over(s, bar), `${label}: arrow ${arrow.id} goes over bar ${bar.id} (${arrow.d})`);
      }
    });
  }
  for (let i = 0; i < read.length; i++) {
    for (let j = i + 1; j < read.length; j++) {
      for (const s of read[i].stretches) {
        for (const t of read[j].stretches) {
          assert.ok(together(s, t) <= 1,
            `${label}: arrows ${read[i].arrow.id} and ${read[j].arrow.id} run along each other`
            + ` (${read[i].arrow.d} | ${read[j].arrow.d})`);
        }
      }
    }
  }
}

// A website's plan: two tasks before the build, the second starting before the first ends, so the
// first one's arrow had to go past it (it went over it) and both came into the build on one line.
const WEBSITE = [
  ['Discovery call', '2026-11-10', '2026-11-10'],
  ['Wireframes', '2026-11-11', '2026-11-13'],
  ['Visual design', '2026-11-16', '2026-11-20'],
  ['Photo shoot', '2026-11-20', '2026-11-21'],
  ['Build the site', '2026-11-22', '2026-12-03'],
  ['Online orders', '2026-12-04', '2026-12-05'],
  ['Launch', '2026-12-06', '2026-12-06', true],
].map(([title, start, end, milestone], i) => ({
  id: i + 1, depth: 0, title, start_date: start, end_date: end, is_milestone: Boolean(milestone),
  progress: 0, state: 'upcoming',
}));
const WEBSITE_LINKS = [[2, 3], [3, 5], [4, 5], [5, 6], [6, 7]]
  .map(([from, to], i) => ({ id: i + 1, predecessor_id: from, successor_id: to, type: 'FS', lag_days: 0 }));

// Every kind of link, with chains, a link into a busy edge and long ones past other bars.
const MIXED = [
  ['Pick the name', '2026-11-12', '2026-11-16'],
  ['Design the site', '2026-11-17', '2026-11-21'],
  ['Build the site', '2026-11-22', '2026-12-03'],
  ['Online orders', '2026-12-04', '2026-12-05'],
  ['Product photos', '2026-11-24', '2026-11-28'],
  ['Menu texts', '2026-11-26', '2026-12-03'],
  ['Opening flyer', '2026-11-30', '2026-12-02'],
  ['Launch', '2026-12-07', '2026-12-07', true],
].map(([title, start, end, milestone], i) => ({
  id: i + 1, depth: 0, title, start_date: start, end_date: end, is_milestone: Boolean(milestone),
  progress: 0, state: 'upcoming',
}));
const MIXED_LINKS = [[1, 2, 'FS'], [2, 3, 'FS'], [3, 4, 'FS'], [3, 5, 'SS', 2], [6, 3, 'FF'],
  [7, 6, 'SF'], [4, 8, 'FS', 1]]
  .map(([from, to, type, lag = 0], i) => ({ id: i + 1, predecessor_id: from, successor_id: to, type, lag_days: lag }));

test('a chart\'s arrows go round the bars and never run along each other', () => {
  for (const [name, tasks, links] of [['website', WEBSITE, WEBSITE_LINKS], ['mixed', MIXED, MIXED_LINKS]]) {
    for (const zoom of SCALES) {
      for (const rows of ROWS) {
        const model = buildModel(tasks, links, { zoom, rowHeight: rows, today: '2026-11-20' });
        assertApart(model, `${name} ${zoom}/${rows}`);
        for (const arrow of model.arrows) {
          const { stretches, end } = readPath(arrow.d);
          const into = model.bars.find((bar) => bar.id === arrow.successor_id);
          const last = stretches.at(-1);
          // Still into the other bar's edge from outside, within its height.
          assert.ok(end.y >= into.y && end.y <= into.y + into.height, `${name} ${zoom}/${rows}: ${arrow.d}`);
          assert.equal(last.from.y, last.to.y);
        }
      }
    }
  }
});

test('the arrow that went over a bar on its way down goes round it', () => {
  const model = buildModel(WEBSITE, WEBSITE_LINKS, { zoom: 'week', rowHeight: 'compact', today: '2026-11-20' });
  const photo = model.bars.find((bar) => bar.id === 4);
  const arrow = model.arrows.find((a) => a.predecessor_id === 3 && a.successor_id === 5);
  const { stretches } = readPath(arrow.d);
  assert.ok(stretches.every((s) => !over(s, photo)), arrow.d);
  // Both arrows into the build arrive, a little apart, each with its own head.
  const ends = model.arrows.filter((a) => a.successor_id === 5).map((a) => readPath(a.d).end.y);
  assert.equal(ends.length, 2);
  assert.ok(Math.abs(ends[0] - ends[1]) >= 8, `${ends}`);
});

test('a bar being dragged takes its arrows round the other bars', () => {
  const model = buildModel(WEBSITE, WEBSITE_LINKS, { zoom: 'week', rowHeight: 'normal', today: '2026-11-20' });
  const [design, photo, build] = [3, 4, 5].map((id) => model.bars.find((bar) => bar.id === id));
  const alone = readPath(linkPath('FS', design, build, model.rowHeight));
  assert.ok(alone.stretches.some((s) => over(s, photo)), 'on its own it would go over the photo shoot');
  const round = readPath(linkPath('FS', design, build, model.rowHeight, model.bars));
  assert.ok(round.stretches.every((s) => !over(s, photo)), 'with the chart\'s bars it goes round');
});
