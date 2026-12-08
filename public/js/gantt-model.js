/**
 * Geometry of the Gantt chart.
 *
 * This module does NOT touch the DOM: it takes tasks and dependencies and
 * returns where each thing goes, in pixels. It is kept apart from the rendering
 * for two reasons: it can be tested by importing it from Node —without a
 * browser— and the day the chart moves from a CSS grid to full SVG, the
 * arithmetic does not change.
 *
 * The X axis is calendar days. Weekends are shaded, but they count: the working
 * calendar is postponed on purpose.
 */
// i18n.js touches neither the DOM nor storage when it is imported, so Node can
// still load this module. Header labels are written by Intl in the chosen
// language: no month names by hand.
import { dateFormat } from '../suite/i18n.js';
import { addDays, daysBetween } from '../suite/days.js';

/**
 * The margin is not only for looks: it is what lets you scroll to dates before
 * and after the project. Without it, the canvas ends exactly where the last task
 * ends and there is nowhere to go.
 */
export const ZOOMS = {
  day: { dayWidth: 34, rowHeight: 32, margin: 10, snap: 'day' },
  week: { dayWidth: 13, rowHeight: 30, margin: 21, snap: 'week' },
  month: { dayWidth: 5, rowHeight: 28, margin: 45, snap: 'month' },
};

/** How much rows are stretched, so that grabbing short bars is easier. */
export const ROW_HEIGHTS = { compact: 0.8, normal: 1, roomy: 1.45 };

/**
 * How thick a bar is drawn inside its row.
 *
 * It is a proportion and not a fixed number because otherwise changing the row
 * height only pulled the bars apart without making them thicker: the setting
 * seemed to do nothing, which is exactly what happened when the cap was 18 px
 * and the roomy row measured 44. The proportions are chosen so that the normal
 * height comes out the same as the old fixed numbers.
 */
export function barThickness(rowHeight, kind) {
  if (kind === 'phase') return Math.max(6, Math.round(rowHeight * 0.32));
  if (kind === 'milestone') return Math.max(10, Math.round(rowHeight * 0.45));
  if (kind === 'project') return Math.max(12, Math.round(rowHeight * 0.65));
  return Math.max(10, Math.round(rowHeight * 0.56));
}

/* ------------------------------ date arithmetic ----------------------------- */
// Everything in UTC at noon: that way no daylight-saving change moves a day. A day moved and the
// days between two are the kit's (suite/days.js), counted in UTC too, as every module counts them.

const toDate = (iso) => new Date(`${iso}T12:00:00Z`);
const toIso = (d) => d.toISOString().slice(0, 10);

export { addDays, daysBetween };

/** 0 = Sunday … 6 = Saturday */
const weekday = (iso) => toDate(iso).getUTCDay();
const isWeekend = (iso) => weekday(iso) === 0 || weekday(iso) === 6;

/** Goes back to the Monday of that week. */
const toMonday = (iso) => addDays(iso, -((weekday(iso) + 6) % 7));
const toFirstOfMonth = (iso) => `${iso.slice(0, 7)}-01`;

function endOfMonth(iso) {
  const d = toDate(iso);
  return toIso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 12)));
}

/**
 * A header label written by Intl. The dates are UTC noon, so they are read in
 * UTC too: in the browser's own zone a day far enough east or west could slip.
 */
const label = (iso, options) => dateFormat({ ...options, timeZone: 'UTC' }).format(toDate(iso));

/* ---------------------------------- range ---------------------------------- */

/**
 * Window of dates to draw. It is stretched a little at both sides so that bars
 * do not sit against the edge, and squared to the Monday or to the 1st
 * depending on the zoom, so that the header starts with a whole column.
 *
 * `minWidth` is the pixels to fill. On a wide screen, the range that comes out
 * of the tasks may not be enough, and the calendar was cut off halfway across
 * the screen leaving the rest black: it was not that there was nothing there,
 * it was that it had not been drawn. It is lengthened at the end until it
 * covers it, squaring again to the Monday or to the end of the month.
 */
export function computeRange(tasks, { zoom = 'week', today, minWidth = 0 } = {}) {
  const { margin, snap, dayWidth } = ZOOMS[zoom] || ZOOMS.week;
  const dates = [];
  for (const t of tasks) {
    if (t.start_date) dates.push(t.start_date);
    if (t.end_date) dates.push(t.end_date);
  }

  let start;
  let end;
  if (dates.length) {
    dates.sort();
    start = dates[0];
    end = dates[dates.length - 1];
  } else {
    // A project without any date yet: today's month is shown.
    start = addDays(today, -7);
    end = addDays(today, 21);
  }

  start = addDays(start, -margin);
  end = addDays(end, margin);

  // Seeing the today line is what turns the chart into something useful, but
  // not at any price: if the whole project was over months ago, stretching up to
  // today would fill the screen with emptiness.
  if (today) {
    if (today < start && daysBetween(today, start) <= 30) start = addDays(today, -margin);
    if (today > end && daysBetween(end, today) <= 30) end = addDays(today, margin);
  }

  const square = () => {
    if (snap === 'week') { start = toMonday(start); end = addDays(toMonday(end), 6); }
    if (snap === 'month') { start = toFirstOfMonth(start); end = endOfMonth(end); }
  };
  square();

  const missing = Math.ceil(minWidth / dayWidth) - (daysBetween(start, end) + 1);
  if (missing > 0) {
    end = addDays(end, missing);
    square();   // the day reached almost never closes the week or the month
  }

  return { start, end, days: daysBetween(start, end) + 1 };
}

/* --------------------------------- header --------------------------------- */

/**
 * The days of the range that pixels [x0, x1) touch: { first, last }, or null when none.
 *
 * The chart is drawn only where it is looked at: one task in 2200 made a range of
 * 63 000 days, and drawing every header cell and weekend band of it took a fifth of a second.
 * The model still spans the whole range —the scroll, the bars and the today line are where they
 * were—, and the calendar's cells are asked for a stretch of it.
 */
function daysIn(days, dayWidth, x0, x1) {
  if (!(days > 0) || !(x1 > x0) || x1 <= 0 || x0 >= days * dayWidth) return null;
  return {
    first: Math.max(0, Math.floor(x0 / dayWidth)),
    last: Math.min(days - 1, Math.ceil(x1 / dayWidth) - 1),
  };
}

/**
 * The header's cells that pixels [x0, x1) touch, the whole range when no stretch is given. A
 * cell is the same object whichever stretch it is asked in: a stretch only leaves out the cells
 * outside it.
 */
function buildHeader(start, days, zoom, dayWidth, x0 = 0, x1 = days * dayWidth) {
  const top = [];
  const bottom = [];
  const seen = daysIn(days, dayWidth, x0, x1);
  if (!seen) return { top, bottom };
  const x = (iso) => daysBetween(start, iso) * dayWidth;
  const end = addDays(start, days - 1);
  const from = addDays(start, seen.first);
  const inside = (cell) => cell.x < x1 && cell.x + cell.width > x0;
  const push = (band, cell) => { if (inside(cell)) band.push(cell); };

  // Top band: months (or years in the month view). It starts at the cell that holds the first
  // day seen: the range's first one (which may start mid-month), or the 1st of a month (of January).
  if (zoom === 'month') {
    const head = toFirstOfMonth(start);
    const january = `${from.slice(0, 4)}-01-01`;
    let cursor = january < head ? head : january;
    while (cursor <= end && x(cursor) < x1) {
      const endOfYear = `${cursor.slice(0, 4)}-12-31`;
      const cut = endOfYear < end ? endOfYear : end;
      push(top, {
        label: label(cursor, { year: 'numeric' }),
        x: Math.max(0, x(cursor)),
        width: (daysBetween(cursor, cut) + 1) * dayWidth,
      });
      cursor = addDays(cut, 1);
    }
  } else {
    const first = toFirstOfMonth(from);
    let cursor = first < start ? start : first;
    while (cursor <= end && x(cursor) < x1) {
      const last = endOfMonth(cursor);
      const cut = last < end ? last : end;
      push(top, {
        label: label(cursor, { month: 'short', year: 'numeric' }),
        x: x(cursor),
        width: (daysBetween(cursor, cut) + 1) * dayWidth,
      });
      cursor = addDays(cut, 1);
    }
  }

  // Bottom band: days, weeks or months depending on the zoom.
  if (zoom === 'day') {
    for (let i = seen.first; i <= seen.last; i++) {
      const iso = addDays(start, i);
      push(bottom, {
        label: label(iso, { day: 'numeric' }),
        x: i * dayWidth,
        width: dayWidth,
        weekend: isWeekend(iso),
        iso,
      });
    }
  } else if (zoom === 'week') {
    for (let i = seen.first - (seen.first % 7); i <= seen.last; i += 7) {
      const iso = addDays(start, i);
      push(bottom, {
        label: label(iso, { day: 'numeric', month: 'short' }),
        x: i * dayWidth,
        width: Math.min(7, days - i) * dayWidth,
        weekend: false,
        iso,
      });
    }
  } else {
    let cursor = toFirstOfMonth(from);
    while (cursor <= end && x(cursor) < x1) {
      const last = endOfMonth(cursor);
      const cut = last < end ? last : end;
      push(bottom, {
        label: label(cursor, { month: 'short' }),
        x: Math.max(0, x(cursor)),
        width: (daysBetween(cursor, cut) + 1) * dayWidth,
        weekend: false,
        iso: cursor,
      });
      cursor = addDays(cut, 1);
    }
  }

  return { top, bottom };
}

/**
 * The weekend bands that pixels [x0, x1) touch, the whole range when no stretch is given.
 * Saturday and Sunday in a row are drawn as a single band, so the days are gone through from the
 * Monday of the first week seen (no band crosses into a Monday) to a day after the last one (a
 * Saturday seen takes its Sunday).
 */
function buildWeekends(start, days, dayWidth, x0 = 0, x1 = days * dayWidth) {
  const weekends = [];
  const seen = daysIn(days, dayWidth, x0, x1);
  if (!seen) return weekends;
  const first = weekday(start);
  const dayOf = (i) => (first + i) % 7;
  const stop = Math.min(days - 1, seen.last + 1);
  for (let i = Math.max(0, seen.first - ((dayOf(seen.first) + 6) % 7)); i <= stop; i++) {
    const d = dayOf(i);
    if (d !== 0 && d !== 6) continue;
    const previous = weekends[weekends.length - 1];
    if (previous && previous.until === i - 1) {
      previous.width += dayWidth;
      previous.until = i;
    } else weekends.push({ x: i * dayWidth, width: dayWidth, until: i });
  }
  return weekends.filter((w) => w.x < x1 && w.x + w.width > x0);
}

/**
 * The header's cells of a model ({ top, bottom }) that pixels [x0, x1) touch: what the chart
 * draws of it for the stretch in view (gantt.js, calendar).
 */
export const headerIn = (model, x0, x1) =>
  buildHeader(model.start, model.days, model.zoom, model.dayWidth, x0, x1);

/** A model's weekend bands that pixels [x0, x1) touch; none in the month view. */
export const weekendsIn = (model, x0, x1) =>
  (model.zoom === 'month' ? [] : buildWeekends(model.start, model.days, model.dayWidth, x0, x1));

/**
 * `header` and `weekends` of the whole range, worked out the first time they are read: the chart
 * itself asks only for a stretch (headerIn, weekendsIn), and an expanded project of the overview
 * never asks.
 */
function calendarOf(model) {
  let header = null;
  let weekends = null;
  Object.defineProperties(model, {
    header: { enumerable: true, get: () => (header ??= headerIn(model, 0, model.width)) },
    weekends: { enumerable: true, get: () => (weekends ??= weekendsIn(model, 0, model.width)) },
  });
  return model;
}

/* --------------------------------- arrows --------------------------------- */

const EXIT = { FS: 'end', SS: 'start', FF: 'end', SF: 'start' };
const ENTRY = { FS: 'start', SS: 'start', FF: 'end', SF: 'end' };

const ELBOW = 11;     // how far the arrow moves away from the bar it leaves before turning
const APPROACH = 16;  // the last stretch, outside the bar it enters: room for the head after a turn
const RADIUS = 5;     // how round the turns are, less where the stretches are short
const MIN_OUT = 6;    // the least an arrow goes out of its bar before a single turn
const SPACING = 5;    // the least room between two arrows running side by side
const LANE = 3;       // a step to either side of the line between two rows, for arrows along it
const CLEAR = 4;      // the least room between an arrow and the end of a bar it goes past
const CLEAR_Y = 2;    // the same above or below a bar: between rows there is little room
const SPREAD = 10;    // how far apart the ends of several arrows at one edge of a bar are: a head

/**
 * Where an arrow of `type` from `from` to `to` runs, as the stretches it is made of: out of its
 * bar to x1, along the line between its row and the next one towards the other bar (gA) to w,
 * along the line next to the other bar's row (gB) to x2, and into the other bar. Most arrows use
 * few of these: when x1, w and x2 are one, it is a single turn; when the rows are next to each
 * other, the two lines are one.
 *
 * The arrow always reaches the bar it goes into from outside, along a last straight stretch:
 * from the left into a start, from the right into an end. When there is no room for that
 * between the two ends —the successor starts right after the predecessor ends, the most
 * frequent case of all, or before it— the arrow goes round through the gap between the two
 * rows instead: out of the predecessor, down, back past the successor's edge, and in. Coming
 * back along the row instead ran the line and its head inside the successor's bar.
 */
function planArrow(from, to, type, rowHeight) {
  const out = (EXIT[type] || 'end') === 'end' ? 1 : -1;      // out forwards from an end
  const into = (ENTRY[type] || 'start') === 'start' ? 1 : -1; // in from the left into a start
  const leave = from.x + out * ELBOW;      // where the arrow turns once out of its bar
  const reach = to.x - into * APPROACH;    // where it turns to go in
  const rowA = Math.floor(from.y / rowHeight);
  const rowB = Math.floor(to.y / rowHeight);
  const down = rowB >= rowA ? 1 : -1;
  const plan = {
    from, to, out, into,
    gA: (down === 1 ? rowA + 1 : rowA) * rowHeight,
    gB: (down === 1 ? rowB : rowB + 1) * rowHeight,
    laneA: 0, laneB: 0,
  };
  if (out === into) {                                  // FS, SF
    // One turn where the arrow, going on the way it left, still meets the other end from
    // outside: at its elbow, or sooner when the other end is close, as long as it is out of its
    // own bar first.
    const turn = into === 1 ? Math.min(leave, reach) : Math.max(leave, reach);
    if ((turn - from.x) * out >= MIN_OUT) return { ...plan, x1: turn, w: turn, x2: turn };
    // Round through the gap between the rows. The way back along the gap is never shorter than
    // two turns: shorter, it showed as a little kink.
    const back = into === 1 ? Math.min(reach, leave - 2 * RADIUS) : Math.max(reach, leave + 2 * RADIUS);
    return { ...plan, x1: leave, w: back, x2: back };
  }
  // SS, FF: the turn is past both ends.
  const x = into === 1 ? Math.min(leave, reach) : Math.max(leave, reach);
  return { ...plan, x1: x, w: x, x2: x };
}

/** Whether `plan` keeps out of its own bars where it must: out before turning, in from outside. */
const fits = (p) => (p.x1 - p.from.x) * p.out >= MIN_OUT && (p.to.x - p.x2) * p.into >= APPROACH;

/** The corners of `plan`, from its start to its end, with no repeated point nor straight joint. */
function cornersOf(p) {
  const yA = p.gA + p.laneA * LANE;
  const yB = (p.gA === p.gB ? p.gA + p.laneA * LANE : p.gB + p.laneB * LANE);
  const points = [p.from, { x: p.x1, y: p.from.y }, { x: p.x1, y: yA }, { x: p.w, y: yA },
    { x: p.w, y: yB }, { x: p.x2, y: yB }, { x: p.x2, y: p.to.y }, p.to];
  const same = (a, b) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
  const c = points.filter((pt, i) => i === 0 || !same(pt, points[i - 1]));
  for (let i = c.length - 2; i > 0; i--) {
    const [a, m, b] = [c[i - 1], c[i], c[i + 1]];
    if ((a.x === m.x && m.x === b.x) || (a.y === m.y && m.y === b.y)) c.splice(i, 1);
  }
  return c;
}

/** The straight stretches between `corners`, each as { x0, y0, x1, y1, vertical }. */
function stretchesOf(corners) {
  const out = [];
  for (let i = 1; i < corners.length; i++) {
    const a = corners[i - 1];
    const b = corners[i];
    out.push({ x0: a.x, y0: a.y, x1: b.x, y1: b.y, vertical: a.x === b.x });
  }
  return out;
}

const span = (u, v) => [Math.min(u, v), Math.max(u, v)];

/** Whether stretch `s` goes over `bar` (its box widened by CLEAR and CLEAR_Y). */
function crosses(s, bar) {
  const [x0, x1] = span(s.x0, s.x1);
  const [y0, y1] = span(s.y0, s.y1);
  return x0 < bar.x + bar.width + CLEAR && x1 > bar.x - CLEAR
    && y0 < bar.y + bar.height + CLEAR_Y && y1 > bar.y - CLEAR_Y;
}

/** How much of stretch `s` runs along `t`, closer than two arrows may be. */
function alongside(s, t) {
  if (s.vertical !== t.vertical) return 0;
  const gap = s.vertical ? SPACING : LANE;
  const near = s.vertical ? Math.abs(s.x0 - t.x0) : Math.abs(s.y0 - t.y0);
  if (near >= gap - 0.01) return 0;
  const [a0, a1] = s.vertical ? span(s.y0, s.y1) : span(s.x0, s.x1);
  const [b0, b1] = t.vertical ? span(t.y0, t.y1) : span(t.x0, t.x1);
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

/**
 * What a plan costs: going over a bar most, running along another arrow next, then every turn
 * and every pixel away from where the plan first was. The first stretch starts at its own bar's
 * edge and the last ends at the other's: those two bars don't count for them.
 */
function costOf(p, base, around) {
  const stretches = stretchesOf(cornersOf(p));
  let cost = stretches.length * 4;
  stretches.forEach((s, i) => {
    for (const bar of around.bars) {
      if ((i === 0 && bar === around.a) || (i === stretches.length - 1 && bar === around.b)) continue;
      if (crosses(s, bar)) cost += 1000;
    }
    for (const t of around.taken) {
      const length = alongside(s, t);
      if (length > 0.5) cost += 100 + length;
    }
  });
  return cost + 0.05 * (Math.abs(p.x1 - base.x1) + Math.abs(p.w - base.w) + Math.abs(p.x2 - base.x2))
    + 2 * (Math.abs(p.laneA) + Math.abs(p.laneB));
}

/**
 * The plan of an arrow moved off the bars it would go over and the arrows it would run along,
 * if it can be: its turns tried a few pixels at a time, together and apart, and the gaps' lines
 * one lane to either side, keeping whatever costs less until nothing does.
 */
function settle(base, around) {
  let best = base;
  let bestCost = costOf(base, base, around);
  const clean = (cornersOf(base).length - 1) * 4;
  if (bestCost <= clean + 0.01) return base;

  const groups = [['x1', 'w', 'x2'], ['x1', 'w'], ['w', 'x2'], ['x1'], ['w'], ['x2']];
  for (let round = 0; round < 3; round++) {
    let better = false;
    for (const group of groups) {
      const from = best[group[0]];
      if (!group.every((key) => best[key] === from)) continue;
      const tries = new Set();
      for (let k = 1; k <= 10; k++) tries.add(from + k * SPACING).add(from - k * SPACING);
      // Just past either side of each bar in its rows.
      for (const bar of around.bars) {
        for (let k = 0; k < 3; k++) {
          tries.add(bar.x - CLEAR - 1 - k * SPACING).add(bar.x + bar.width + CLEAR + 1 + k * SPACING);
        }
      }
      for (const x of tries) {
        const next = { ...best };
        for (const key of group) next[key] = x;
        if (!fits(next)) continue;
        const cost = costOf(next, base, around);
        if (cost < bestCost - 0.01) { best = next; bestCost = cost; better = true; }
      }
    }
    for (const key of base.gA === base.gB ? ['laneA'] : ['laneA', 'laneB']) {
      for (const lane of [-1, 0, 1]) {
        const next = { ...best, [key]: lane };
        const cost = costOf(next, base, around);
        if (cost < bestCost - 0.01) { best = next; bestCost = cost; better = true; }
      }
    }
    if (!better || bestCost <= clean + 0.01) break;
  }
  return best;
}

/** The bars in the rows from `y0` to `y1`: the only ones an arrow between them can go over. */
const barsBetween = (bars, y0, y1, rowHeight) => {
  const [top, bottom] = span(y0, y1);
  const first = Math.floor(top / rowHeight) * rowHeight;
  const last = (Math.floor(bottom / rowHeight) + 1) * rowHeight;
  return bars.filter((bar) => bar.y + bar.height > first && bar.y < last);
};

const edgeOf = (bar, side) => (side === 'start' ? bar.x : bar.x + bar.width);

/**
 * Orthogonal path between two points of two bars, with rounded turns, on its own: nothing else
 * in the chart is looked at.
 */
export function arrowPath(from, to, type, rowHeight) {
  return roundedPath(cornersOf(planArrow(from, to, type, rowHeight)));
}

/**
 * The path of an arrow of `type` from bar `a` to bar `b`. With the chart's `bars`, it goes round
 * them; a bar being dragged redraws its own arrows with it as it goes (gantt.js), and those don't
 * look at the other arrows: the chart is drawn again, all of them together, when it is let go.
 */
export function linkPath(type, a, b, rowHeight, bars = []) {
  const kind = EXIT[type] ? type : 'FS';
  const from = { x: edgeOf(a, EXIT[kind]), y: a.centerY };
  const to = { x: edgeOf(b, ENTRY[kind]), y: b.centerY };
  const base = planArrow(from, to, kind, rowHeight);
  const around = { a, b, bars: barsBetween(bars, from.y, to.y, rowHeight), taken: [] };
  return roundedPath(cornersOf(settle(base, around)));
}

/**
 * The paths of all of a chart's arrows, laid out together so that they keep apart: none goes
 * over a bar when it can go round it, and none runs along another one —two arrows on the same
 * line made it hard to tell where each came from and where it went— but a few pixels beside it.
 * Several arrows at the same edge of a bar leave or arrive a little apart too.
 *
 * `links` are [{ id, type, a, b }] with the bars at their ends; it answers id → path.
 */
export function routeArrows(links, bars, rowHeight) {
  // The ends at each edge of each bar, spread over its height.
  const ends = new Map();
  const endAt = (bar, side, link, other, role) => {
    const key = `${bar.id}:${side}`;
    if (!ends.has(key)) ends.set(key, []);
    ends.get(key).push({ link, role, bar, toward: other.centerY });
  };
  for (const link of links) {
    const kind = EXIT[link.type] ? link.type : 'FS';
    endAt(link.a, EXIT[kind], link, link.b, 'a');
    endAt(link.b, ENTRY[kind], link, link.a, 'b');
  }
  /** Each end's px off its bar's middle, `${link.id}:a` or `:b`, in the order `before` sorts. */
  const spread = (before) => {
    const offset = new Map();
    for (const list of ends.values()) {
      if (list.length < 2 || list[0].bar.kind === 'milestone') continue;
      list.sort(before);
      const room = Math.max(0, list[0].bar.height / 2 - 1.5);
      const step = Math.min(SPREAD, (2 * room) / (list.length - 1));
      list.forEach((end, i) => offset.set(`${end.link.id}:${end.role}`, (i - (list.length - 1) / 2) * step));
    }
    return offset;
  };

  // Top to bottom, each arrow settles around the bars and the arrows already laid.
  const order = [...links].sort((p, q) => (Math.min(p.a.centerY, p.b.centerY) - Math.min(q.a.centerY, q.b.centerY))
    || (p.a.x - q.a.x));
  const lay = (offset) => {
    const taken = [];
    const plans = new Map();
    for (const link of order) {
      const kind = EXIT[link.type] ? link.type : 'FS';
      const from = { x: edgeOf(link.a, EXIT[kind]), y: link.a.centerY + (offset.get(`${link.id}:a`) || 0) };
      const to = { x: edgeOf(link.b, ENTRY[kind]), y: link.b.centerY + (offset.get(`${link.id}:b`) || 0) };
      const base = planArrow(from, to, kind, rowHeight);
      const near = barsBetween(bars, from.y, to.y, rowHeight);
      // Only the arrows already laid in the same rows can run along this one.
      const [top, bottom] = span(from.y, to.y);
      const beside = taken.filter((t) => Math.max(t.y0, t.y1) >= top - rowHeight
        && Math.min(t.y0, t.y1) <= bottom + rowHeight);
      const plan = settle(base, { a: link.a, b: link.b, bars: near, taken: beside });
      taken.push(...stretchesOf(cornersOf(plan)));
      plans.set(link.id, plan);
    }
    return plans;
  };

  // First by where the other ends are; then, knowing where each arrow turns next to the bar, so
  // that they don't cross there: of those that come from (or go to) rows above, the one that turns
  // nearer the bar takes the higher place, and of those below, the lower one.
  const firstOffsets = spread((p, q) => p.toward - q.toward);
  const first = lay(firstOffsets);
  const turn = (end) => {
    const plan = first.get(end.link.id);
    return end.role === 'a' ? Math.abs(plan.x1 - plan.from.x) : Math.abs(plan.to.x - plan.x2);
  };
  const above = (end) => end.toward < end.bar.centerY;
  const offsets = spread((p, q) => (above(q) - above(p))
    || (above(p) ? turn(p) - turn(q) : turn(q) - turn(p))
    || p.toward - q.toward);
  const moved = [...offsets].some(([key, px]) => firstOffsets.get(key) !== px);
  const plans = moved ? lay(offsets) : first;

  const paths = new Map();
  for (const [id, plan] of plans) paths.set(id, roundedPath(cornersOf(plan)));
  return paths;
}

/**
 * An orthogonal line through `points` as a path, each turn rounded with a quadratic curve. The
 * radius is RADIUS at most and half of each stretch next to the turn at most, so short
 * stretches still turn cleanly and the last one keeps a straight end for the arrowhead.
 */
function roundedPath(points) {
  const r = (n) => Math.round(n * 10) / 10;
  const same = (a, b) => a.x === b.x && a.y === b.y;
  // Neither a repeated point nor one in the middle of a straight run is a turn.
  const p = points.filter((pt, i) => i === 0 || !same(pt, points[i - 1]));
  for (let i = p.length - 2; i > 0; i--) {
    const [a, c, b] = [p[i - 1], p[i], p[i + 1]];
    if ((a.x === c.x && c.x === b.x) || (a.y === c.y && c.y === b.y)) p.splice(i, 1);
  }
  const length = (a, b) => Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
  const step = (a, b) => ({ x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) });
  const line = (a, b) => (a.y === b.y ? `H${r(b.x)}` : `V${r(b.y)}`);

  const d = [`M${r(p[0].x)},${r(p[0].y)}`];
  let at = p[0];
  for (let i = 1; i < p.length - 1; i++) {
    const [a, c, b] = [p[i - 1], p[i], p[i + 1]];
    const radius = Math.min(RADIUS, length(a, c) / 2, length(c, b) / 2);
    const inward = step(a, c);
    const outward = step(c, b);
    const start = { x: c.x - inward.x * radius, y: c.y - inward.y * radius };
    const end = { x: c.x + outward.x * radius, y: c.y + outward.y * radius };
    if (!same(at, start)) d.push(line(at, start));
    d.push(`Q${r(c.x)},${r(c.y)} ${r(end.x)},${r(end.y)}`);
    at = end;
  }
  d.push(line(at, p[p.length - 1]));
  return d.join(' ');
}

/* ---------------------------------- model ---------------------------------- */

/**
 * @param {object[]} tasks         already derived and in tree order (with depth)
 * @param {object[]} dependencies
 * @param {object}   options       { zoom, today, rowHeight, minWidth }
 */
export function buildModel(tasks, dependencies = [], options = {}) {
  const zoom = ZOOMS[options.zoom] ? options.zoom : 'week';
  const { dayWidth } = ZOOMS[zoom];
  const rowHeight = Math.round(
    ZOOMS[zoom].rowHeight * (ROW_HEIGHTS[options.rowHeight] || ROW_HEIGHTS.normal),
  );
  const today = options.today;

  const { start, end, days } = computeRange(tasks, {
    zoom, today, minWidth: options.minWidth || 0,
  });
  const width = days * dayWidth;
  const height = Math.max(tasks.length, 1) * rowHeight;

  const column = (iso) => daysBetween(start, iso);

  const bars = [];
  const rows = [];
  const byId = new Map();

  tasks.forEach((t, i) => {
    const y = i * rowHeight;
    rows.push({ id: t.id, y, height: rowHeight, depth: t.depth, title: t.title });

    if (!t.start_date && !t.end_date) return;   // no date at all: empty row

    // With a single date a lone day is drawn. It is the most common case for
    // tasks that only have a due date, and leaving them without a bar hid them
    // precisely in the view meant for seeing everything.
    const from = t.start_date || t.end_date;
    const until = t.end_date || t.start_date;

    const kind = t.is_milestone ? 'milestone' : (t.has_children ? 'phase' : 'bar');
    const barHeight = barThickness(rowHeight, kind);
    const centerY = y + rowHeight / 2;

    // Moving and stretching are not the same permission.
    //
    // A phase moves: dragging it shifts the whole block and its dates come out
    // of its parts again, which is what moving a phase means. Stretching it, on
    // the other hand, says nothing —which of the parts gets longer?—, so phases
    // move but are not resized. A task with a single date does neither: it is
    // not clear which one it would move.
    const draggable = kind === 'phase'
      ? Boolean(t.start_date || t.end_date)
      : Boolean(t.start_date && t.end_date);
    const resizable = kind === 'bar' && draggable;

    let bar;
    if (kind === 'milestone') {
      const side = barThickness(rowHeight, 'milestone');
      const centerX = column(from) * dayWidth + dayWidth / 2;
      bar = {
        id: t.id, kind, state: t.state, title: t.title, depth: t.depth,
        x: centerX - side / 2, width: side, y: centerY - side / 2, height: side,
        centerY, centerX, progress: t.progress, draggable, resizable,
        critical: Boolean(t.critical), slack: t.slack ?? null,
        conflict: Boolean(t.conflicts?.length),
        start_date: from, end_date: until,
      };
    } else {
      const x = column(from) * dayWidth;
      const barWidth = (daysBetween(from, until) + 1) * dayWidth;
      bar = {
        id: t.id, kind, state: t.state, title: t.title, depth: t.depth,
        x, width: barWidth, y: centerY - barHeight / 2, height: barHeight,
        centerY, centerX: x + barWidth / 2, progress: t.progress,
        draggable, resizable,
        critical: Boolean(t.critical), slack: t.slack ?? null,
        conflict: Boolean(t.conflicts?.length),
        start_date: from, end_date: until,
      };
    }
    bars.push(bar);
    byId.set(t.id, bar);
  });

  /* --- arrows --- */
  const arrows = [];
  for (const dep of dependencies) {
    const a = byId.get(dep.predecessor_id);
    const b = byId.get(dep.successor_id);
    if (!a || !b) continue;   // one of the two has no dates: nothing to join
    const type = EXIT[dep.type] ? dep.type : 'FS';
    arrows.push({
      id: dep.id,
      type,
      predecessor_id: dep.predecessor_id,
      successor_id: dep.successor_id,
      critical: Boolean(dep.critical),
      conflict: Boolean(dep.conflict),
      a, b,
    });
  }
  // Laid out all together, so that they keep apart (routeArrows); the bars at their ends were
  // only for that.
  const paths = routeArrows(arrows, bars, rowHeight);
  for (const arrow of arrows) {
    arrow.d = paths.get(arrow.id);
    delete arrow.a;
    delete arrow.b;
  }

  const todayInside = today && today >= start && today <= end;

  // The header and the weekend bands (calendarOf) are not worked out here: the chart asks for
  // the stretch it shows (headerIn, weekendsIn).
  return calendarOf({
    zoom, dayWidth, rowHeight, start, end, days, width, height,
    rows, bars, arrows,
    // The today line goes at the start of the day, not at its centre: it marks
    // the cut between what has already happened and what has not.
    todayX: todayInside ? column(today) * dayWidth : null,
  });
}

/* ------------------------- all the projects at once ------------------------ */

/**
 * Model of the overview chart: several projects on one timeline.
 *
 * Each project takes a row with a bar that goes from its first task to its
 * last. The expanded ones add the rows of their tasks below. The range is
 * shared by all —that is precisely the point of the view: seeing what overlaps
 * with what—, so it is computed over the envelopes of all the projects.
 *
 * No dependencies between projects are drawn because there are none: today a
 * dependency lives inside one project. Those of the expanded projects are
 * drawn.
 */
export function buildOverviewModel(projects, options = {}) {
  const zoom = ZOOMS[options.zoom] ? options.zoom : 'month';
  const { dayWidth } = ZOOMS[zoom];
  const rowHeight = Math.round(
    ZOOMS[zoom].rowHeight * (ROW_HEIGHTS[options.rowHeight] || ROW_HEIGHTS.normal),
  );
  const today = options.today;
  const expanded = new Set(options.expanded || []);

  // The envelopes: the time each project takes up.
  const envelopes = projects.map((p) => ({
    id: p.id,
    start_date: p.actual_start || p.start_date || null,
    end_date: p.actual_end || p.end_date || null,
  }));

  const { start, end, days } = computeRange(envelopes, {
    zoom, today, minWidth: options.minWidth || 0,
  });
  const width = days * dayWidth;
  const column = (iso) => daysBetween(start, iso);

  const rows = [];
  const bars = [];
  const arrows = [];
  let y = 0;

  for (const project of projects) {
    const open = expanded.has(project.id);
    rows.push({
      kind: 'project',
      id: project.id,
      y,
      height: rowHeight,
      title: project.name,
      icon: project.icon,
      color: project.color,
      progress: project.progress,
      expanded: open,
      total: project.total,
      done: project.done_count,
    });

    const env = envelopes.find((e) => e.id === project.id);
    if (env.start_date && env.end_date) {
      const x = column(env.start_date) * dayWidth;
      const barWidth = (daysBetween(env.start_date, env.end_date) + 1) * dayWidth;
      const height = barThickness(rowHeight, 'project');
      bars.push({
        kind: 'project',
        id: project.id,
        title: project.name,
        color: project.color,
        progress: project.progress,
        x,
        width: barWidth,
        y: y + (rowHeight - height) / 2,
        height,
        centerY: y + rowHeight / 2,
        start_date: env.start_date,
        end_date: env.end_date,
        alert: project.overdue_count > 0,
      });
    }
    y += rowHeight;

    if (!open) continue;

    // The tasks of the expanded project, with the usual geometry.
    const inner = buildModel(project.tasks || [], project.dependencies || [], {
      zoom, today, rowHeight: options.rowHeight,
    });
    const offsetX = (column(inner.start)) * dayWidth;
    for (const f of inner.rows) {
      rows.push({ ...f, kind: 'task', y: y + f.y, projectId: project.id });
    }
    for (const b of inner.bars) {
      bars.push({ ...b, x: b.x + offsetX, y: y + b.y, centerY: y + b.centerY,
        centerX: b.centerX + offsetX, projectId: project.id });
    }
    for (const a of inner.arrows) {
      // The path is repositioned by shifting its frame of reference, which is
      // cheaper and safer than recomputing every stretch.
      arrows.push({ ...a, offsetX, offsetY: y });
    }
    y += inner.height;
  }

  return calendarOf({
    zoom,
    dayWidth,
    rowHeight,
    start,
    end,
    days,
    width,
    height: Math.max(y, rowHeight),
    rows,
    bars,
    arrows,
    todayX: today && today >= start && today <= end ? column(today) * dayWidth : null,
  });
}

/** Days the pointer has moved, rounded to whole columns. */
export const daysDragged = (dx, zoom) =>
  Math.round(dx / (ZOOMS[zoom] || ZOOMS.week).dayWidth);
