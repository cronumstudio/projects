/** Rendering of the Gantt chart from the geometry model. */
import {
  buildModel, daysDragged, addDays, daysBetween, linkPath, headerIn, weekendsIn, ZOOMS, ROW_HEIGHTS,
} from './gantt-model.js';
import {
  state, openDetail, updateTask, shiftTask, canEdit, createDependency, notify,
} from './store.js';
import {
  el, append, today, shortDate, dateWithWeekday, floatingNotice, itemRef,
} from './util.js';
import { place } from './place.js';
import { connectRowDrag } from './row-drag.js';
import { stateLabel } from './labels.js';
import { t, numberFormat } from '../suite/i18n.js';
import { HOLD_MS, SLOP } from '../suite/drag.js';
import { asId } from './offline-model.js';

const ZOOM_KEY = 'projects.gantt.zoom';
const ROW_HEIGHT_KEY = 'projects.gantt.row-height';
const WEEKENDS_KEY = 'projects.gantt.weekends';

export const savedZoom = () => {
  const saved = localStorage.getItem(ZOOM_KEY);
  return ZOOMS[saved] ? saved : 'week';
};

/*
 * Where the chart is scrolled sideways, kept between drawings: a project's chart and the overview.
 * Each drawing builds a new canvas, which starts at the beginning of its calendar, so without this
 * ticking a task sent the chart back there. The first drawing of a view places itself on today, and
 * so does a new scale (recenterOnToday); any other goes back to the same day at the left edge, not
 * the same pixels: the calendar may have grown or shrunk at its start meanwhile (a task moved before
 * the first one, a colleague's change), and the same pixels would be another day.
 */
const scrolled = { today: true, x: 0, start: null };

/** The chart's next drawing places itself on today: another view was opened, or another scale. */
export const recenterOnToday = () => { scrolled.today = true; scrolled.start = null; };

/** Waiting for a canvas drawn out of sight to show (keepScroll). */
let shownWatch = null;

/**
 * Scrolls a chart's new canvas to where the one before was (or to today, see `scrolled`) and keeps
 * following it. A canvas drawn where it can't be seen —on a phone, under a task's screen— has no
 * width: it can't be scrolled, and its calendar was measured for none, so it is drawn again once it
 * shows. Until then what was kept stays as it was.
 */
export function keepScroll(canvas, model) {
  shownWatch?.disconnect();
  shownWatch = null;
  if (!canvas.clientWidth) {
    if (typeof ResizeObserver !== 'function') return;
    shownWatch = new ResizeObserver(() => {
      if (canvas.isConnected && !canvas.clientWidth) return;
      shownWatch?.disconnect();
      shownWatch = null;
      // Taken off the page meanwhile, another drawing replaced it: nothing to draw for it.
      if (canvas.isConnected) notify('main');
    });
    shownWatch.observe(canvas);
    return;
  }
  if (scrolled.today) {
    // Today a third of the way in: what comes next matters more than what went.
    canvas.scrollLeft = model.todayX != null ? Math.max(0, model.todayX - canvas.clientWidth / 3) : 0;
    scrolled.today = false;
  } else if (scrolled.start) {
    canvas.scrollLeft = Math.max(0, scrolled.x + daysBetween(model.start, scrolled.start) * model.dayWidth);
  }
  const note = () => { scrolled.x = canvas.scrollLeft; scrolled.start = model.start; };
  note();
  canvas.addEventListener('scroll', note, { passive: true });
}

/* -------------------------------- rendering -------------------------------- */

export function renderGantt(container) {
  const zoom = savedZoom();

  // An arrow is critical when both its ends are, and it is in conflict when
  // the current dates do not respect it. The computation comes from the server;
  // here it is only carried over from the tasks' side to the links' side.
  const critical = new Set(state.tasks.filter((task) => task.critical).map((task) => task.id));
  const broken = new Set(state.tasks.flatMap((task) => (task.conflicts || [])
    .map((c) => c.dependency_id)));
  const links = state.dependencies.map((d) => ({
    ...d,
    critical: critical.has(d.predecessor_id) && critical.has(d.successor_id),
    conflict: broken.has(d.id),
  }));

  // The frame goes into the page empty and is measured before anything is
  // drawn inside. The model needs to know how many pixels to fill: otherwise,
  // on a wide screen the calendar is cut off halfway across and the rest stays
  // black, as if there were no days there.
  // The chart is only drawn again with nothing carried (carrying, below), so a drag's label still
  // on the page belongs to a drag that is gone: it goes too.
  for (const stray of place.root.querySelectorAll('.drag-notice')) stray.remove();

  const { list, canvas, dates, settle } = ganttFrame(container, { zoom });

  const model = buildModel(state.tasks, links, {
    zoom, today: today(), rowHeight: savedRowHeight(), minWidth: canvas.clientWidth,
  });

  const rows = el('ul', { class: 'gantt__rows' });
  // Looked up by id, not searched row by row: on a project of hundreds of tasks that search was
  // the whole list once per row.
  const taskOf = new Map(state.tasks.map((task) => [task.id, task]));
  for (const row of model.rows) {
    const task = taskOf.get(row.id);
    rows.append(el('li', {
      'data-id': row.id,
      ...itemRef('task', row.id, row.title),
      class: `gantt__row${state.detailId === row.id ? ' is-open' : ''}`
        + `${task?.status === 'done' ? ' is-done' : ''}`,
      style: { height: `${row.height}px`, '--indent': `${row.depth * 14}px` },
      title: row.title,
      onClick: () => openDetail(row.id),
    }, el('span', { class: 'gantt__row-text', text: row.title })));
  }
  list.append(rows);
  // Reorganising the tree is done here, in the names column: to the right,
  // dragging already means something else —moving dates— and cannot mean two.
  // A thin gap: a row's height of room would put every name below it one row
  // away from its bar.
  connectRowDrag(rows, { gap: 'thin', indent: (depth) => 10 + depth * 14 });

  /* --- date header, weekends and day lines: only the stretch in view (calendar) --- */
  const cal = calendar(model);

  /* --- body --- */
  const body = el('div', {
    class: 'gantt__body',
    style: { width: `${model.width}px`, height: `${model.height}px` },
  });

  // The order matters: the row striping goes below everything. It used to be
  // on top, and as it is an opaque colour it covered the weekends and the day
  // lines on every other row: half the grid vanished. Now the weekend shading,
  // which is translucent, falls over both row tones and shows the same on both.
  model.rows.forEach((r, i) => {
    if (i % 2) {
      body.append(el('span', {
        class: 'gantt__row-band',
        style: { top: `${r.y}px`, height: `${r.height}px` },
      }));
    }
  });
  body.append(cal.layer);

  if (model.todayX != null) {
    body.append(el('span', { class: 'gantt__today', style: { left: `${model.todayX}px` } }));
  }

  body.append(arrowLayer(model));

  const editable = canEdit();
  for (const bar of model.bars) body.append(renderBar(bar, model, editable));
  if (editable) connectLinking(body);
  // A finger held on a bar to pick it up would otherwise open the phone's own menu over it.
  if (editable) {
    body.addEventListener('contextmenu', (ev) => {
      if (ev.target.closest?.('.gantt__bar')) ev.preventDefault();
    });
  }

  dates.append(cal.header);
  canvas.append(body);

  // On today only when the view opens: done on every drawing, the chart would jump each time a
  // task is ticked.
  keepScroll(canvas, model);
  // At once, not on the scroll event: that one comes a frame later, and for a frame the dates
  // would say the beginning of the calendar over bars that are today.
  settle(model.width);
  // Where the chart has been put, before the first frame: its calendar is drawn there at once.
  cal.follow(canvas);
  return canvas;
}

/**
 * The chart's frame, empty: the dates on top, and below them the names column and the canvas.
 * The dates are a strip of their own, which sticks to the top of the view while the page goes
 * down a long project (position: sticky), so that the bars at the bottom still say which day
 * they are. Inside the canvas they couldn't: the canvas scrolls sideways, and a sticky child
 * sticks to the box that scrolls nearest to it, which never goes down. So the strip follows
 * the canvas sideways instead, and the canvas follows it when it is the strip that is swiped.
 *
 * With a mouse, the sideways scrollbar is a strip of its own too, stuck to the foot of the view
 * (above the add bar): the canvas's own one is at the very end of the chart, and on a long project
 * you had to go all the way down to reach it. `settle(width)` sizes it once the chart is drawn and
 * puts the dates and the strip where the canvas is.
 */
export function ganttFrame(container, { zoom, cls = '' }) {
  const dates = el('div', { class: 'gantt__dates' });
  const list = el('div', { class: 'gantt__list' });
  const canvas = el('div', { class: 'gantt__canvas' });
  const track = el('div', { class: 'gantt__track' });
  const scrollbar = el('div', { class: 'gantt__scroll' }, track);
  const frame = el('div', { class: `gantt${cls ? ` ${cls}` : ''}`, 'data-zoom': zoom },
    el('div', { class: 'gantt__top' }, el('div', { class: 'gantt__spacer' }), dates),
    el('div', { class: 'gantt__main' }, list, canvas),
    el('div', { class: 'gantt__foot' }, el('div', { class: 'gantt__foot-spacer' }), scrollbar));
  container.append(frame);
  // Each one only moves the others when they differ, so the echo of a move ends there.
  const strips = [canvas, dates, scrollbar];
  for (const from of strips) {
    from.addEventListener('scroll', () => {
      for (const to of strips) if (to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft;
    }, { passive: true });
  }
  connectPan(canvas);
  const settle = (width) => {
    track.style.width = `${width}px`;
    dates.scrollLeft = canvas.scrollLeft;
    scrollbar.scrollLeft = canvas.scrollLeft;
    // The add bar comes into the view after the chart and sticks to the same foot: the strip
    // stays just above it, measured once both are on the page.
    requestAnimationFrame(() => {
      const foot = frame.parentElement?.querySelector(':scope > .add-task');
      frame.style.setProperty('--gantt-foot', `${foot ? foot.offsetHeight : 0}px`);
    });
  };
  return { list, canvas, dates, settle };
}

/**
 * With a mouse, pressing on an empty spot of the chart and dragging moves it every way, as a
 * finger does: sideways the canvas, up and down the view it is in. The bars and their handles
 * keep their own drag, which moves dates; a gap between them is only ever for looking around.
 */
function connectPan(canvas) {
  canvas.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType !== 'mouse' || ev.button !== 0) return;
    if (ev.target.closest?.('.gantt__bar, .gantt__handle')) return;
    const view = scrollerOf(canvas);
    const x0 = ev.clientX;
    const y0 = ev.clientY;
    const left = canvas.scrollLeft;
    const top = view.scrollTop;
    // Otherwise the drag selects the dates and names it passes over.
    ev.preventDefault();
    canvas.classList.add('is-panning');
    const move = (e) => {
      canvas.scrollLeft = left - (e.clientX - x0);
      view.scrollTop = top - (e.clientY - y0);
    };
    const end = () => {
      canvas.classList.remove('is-panning');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    // With the window's signal too: Projects unmounted mid-gesture leaves nothing on the page.
    const { signal } = place;
    window.addEventListener('pointermove', move, { signal });
    window.addEventListener('pointerup', end, { signal });
    window.addEventListener('pointercancel', end, { signal });
  });
}

/** The nearest box that scrolls up and down around `node`: the view, or the page itself. */
function scrollerOf(node) {
  for (let box = node.parentElement; box; box = box.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
  }
  return document.scrollingElement || document.documentElement;
}

/** How far past each side of the canvas the calendar is drawn: a canvas's width, at least this. */
export const CALENDAR_MARGIN = 800;

/**
 * The calendar of a chart: the two bands of dates (`header`, for the dates strip) and, in the
 * body, the weekend bands and a line at each column (`layer`, under the today line and the bars).
 *
 * They are drawn only for the stretch in view and a margin at each side, and drawn again as the
 * canvas scrolls out of it (`follow`): one task in 2200 made a range of 63 000 days,
 * and a cell, a band and a line for every one of them were 20 000 nodes and a fifth of a second
 * before anything showed. The header and the body keep the whole range's width, so the scroll,
 * the bars, the arrows and the today line are where they always were.
 *
 * Bands: months (or years) on top, days or weeks below. Each label is a span of its own inside
 * its cell: on top it sticks to the left edge of the strip while its month is in view, so the
 * band always says which month the columns below are, and the next month's cell pushes it out as
 * it arrives (styles.css, .gantt__label). The cell of a month that began off screen is drawn: a
 * stretch takes every cell it touches.
 */
export function calendar(model, { weekends = weekendsShown() } = {}) {
  const top = el('div', { class: 'gantt__band gantt__band--top' });
  const bottom = el('div', { class: 'gantt__band gantt__band--bottom' });
  const header = el('div', { class: 'gantt__header', style: { width: `${model.width}px` } }, top, bottom);
  const layer = el('div', { class: 'gantt__days' });
  const cell = (c) => el('span', {
    class: `gantt__cell${c.weekend ? ' is-weekend' : ''}`,
    style: { left: `${c.x}px`, width: `${c.width}px` },
  }, el('span', { class: 'gantt__label', text: c.label }));

  // The pixels drawn now, [from, to), within the chart.
  let drawn = null;
  const within = (x) => Math.min(model.width, Math.max(0, x));

  /**
   * The canvas shows pixels [left, left + width): what is drawn is that and a margin at each side.
   * Nothing is drawn again while half the margin is still drawn at both sides. Says if it drew.
   */
  const show = (left, width) => {
    const margin = Math.max(width, CALENDAR_MARGIN);
    if (drawn && drawn[0] <= within(left - margin / 2) && drawn[1] >= within(left + width + margin / 2)) {
      return false;
    }
    const x0 = left - margin;
    const x1 = left + width + margin;
    const cells = headerIn(model, x0, x1);
    top.replaceChildren(...cells.top.map(cell));
    bottom.replaceChildren(...cells.bottom.map(cell));
    // The weekends under the lines, as they always went.
    layer.replaceChildren(
      ...(weekends ? weekendsIn(model, x0, x1) : []).map((w) => el('span', {
        class: 'gantt__weekend', style: { left: `${w.x}px`, width: `${w.width}px` },
      })),
      ...cells.bottom.map((c) => el('span', { class: 'gantt__vline', style: { left: `${c.x}px` } })),
    );
    drawn = [within(x0), within(x1)];
    return true;
  };

  /**
   * Draws where `canvas` is now, at once (the first frame shows it), and then where it goes: once a
   * frame at most, on a scroll (the dates strip and the scrollbar move the canvas, so they come
   * through it too) or a change of its width.
   */
  const follow = (canvas) => {
    let frame = 0;
    const update = () => { frame = 0; show(canvas.scrollLeft, canvas.clientWidth); };
    const later = () => { frame ||= requestAnimationFrame(update); };
    update();
    canvas.addEventListener('scroll', later, { passive: true });
    if (typeof ResizeObserver === 'function') {
      const watch = new ResizeObserver(() => { if (canvas.isConnected) later(); else watch.disconnect(); });
      watch.observe(canvas);
    }
  };

  return { header, layer, show, follow };
}

/* --------------------------------- arrows --------------------------------- */

const SVG = 'http://www.w3.org/2000/svg';

/**
 * A chart's arrows, in one layer over its rows: a project's, and the overview's, whose arrows come
 * from each expanded project's rows, lower down. Those carry where their rows are (`offsetX`,
 * `offsetY`) and are moved there in a group, instead of every stretch being worked out again.
 */
export function arrowLayer(model) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'gantt__arrows');
  svg.setAttribute('width', model.width);
  svg.setAttribute('height', model.height);

  const defs = document.createElementNS(SVG, 'defs');
  for (const [id, cls] of [['arrowhead', 'gantt__arrowhead'], ['arrowhead-critical', 'gantt__arrowhead is-critical']]) {
    const marker = document.createElementNS(SVG, 'marker');
    marker.setAttribute('id', id);
    marker.setAttribute('viewBox', '0 0 8 8');
    marker.setAttribute('refX', '7');
    marker.setAttribute('refY', '4');
    marker.setAttribute('markerWidth', '7');
    marker.setAttribute('markerHeight', '7');
    marker.setAttribute('orient', 'auto-start-reverse');
    const head = document.createElementNS(SVG, 'path');
    head.setAttribute('d', 'M0,1 L7,4 L0,7 z');
    head.setAttribute('class', cls);
    marker.append(head);
    defs.append(marker);
  }
  svg.append(defs);

  for (const arrow of model.arrows) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', arrow.d);
    // A bar being dragged finds its own arrows by this, to take them along (connectBarDrag).
    path.dataset.dep = String(arrow.id);
    path.setAttribute('class', `gantt__arrow${arrow.critical ? ' is-critical' : ''}`
      + `${arrow.conflict ? ' is-conflict' : ''}`);
    path.setAttribute('marker-end',
      `url(#${arrow.critical || arrow.conflict ? 'arrowhead-critical' : 'arrowhead'})`);
    const dx = arrow.offsetX || 0;
    const dy = arrow.offsetY || 0;
    if (!dx && !dy) {
      svg.append(path);
      continue;
    }
    const group = document.createElementNS(SVG, 'g');
    group.setAttribute('transform', `translate(${dx},${dy})`);
    group.append(path);
    svg.append(group);
  }
  return svg;
}

/* ---------------------------------- bars ---------------------------------- */

const GRIP = 7;   // pixels at each edge that are used to resize
const TOUCH_GRIP = 22;   // the same with a finger, at most a bar's third and a bit

function renderBar(bar, model, editable) {
  const slack = bar.critical ? t('gantt.bar.critical')
    : (bar.slack != null ? t('gantt.bar.slack', { n: bar.slack }) : '');
  const dates = bar.kind === 'milestone'
    ? shortDate(bar.start_date)
    : t('gantt.bar.range', { start: shortDate(bar.start_date), end: shortDate(bar.end_date) });

  const node = el('div', {
    ...itemRef('task', bar.id, bar.title),
    class: `gantt__bar gantt__bar--${bar.kind} state-${bar.state}`
      + `${bar.critical ? ' is-critical' : ''}${bar.conflict ? ' is-conflict' : ''}`,
    style: {
      left: `${bar.x}px`, top: `${bar.y}px`,
      width: `${bar.width}px`, height: `${bar.height}px`,
    },
    title: `${bar.title}\n${dates}`
      + `\n${stateLabel(bar.state)}${slack ? ` · ${slack}` : ''}`,
  });

  if (bar.kind !== 'milestone' && bar.progress > 0) {
    node.append(el('span', {
      class: 'gantt__progress',
      style: { width: `${Math.min(100, bar.progress)}%` },
    }));
  }
  node.dataset.task = String(bar.id);

  // Handles for linking: you pull from one edge of a bar to another bar's edge.
  // Which edges are joined decides the kind of dependency, so all four come
  // from the same gesture without having to pick them in any drop-down.
  //
  // Only when the bar is wide enough: at the month scale a three-day task is
  // fifteen pixels wide and two ten-pixel handles do not fit without covering
  // the whole bar. There, linking is done from the detail panel.
  // Phases are left out: dependencies go between the parts, not between the
  // envelopes, and the server would reject them anyway.
  if (editable && bar.kind !== 'phase' && bar.width >= 26) {
    for (const edge of ['start', 'end']) {
      const handle = el('span', {
        class: `gantt__handle gantt__handle--${edge}`,
        title: edge === 'end' ? t('gantt.handle.end') : t('gantt.handle.start'),
      });
      handle.dataset.task = String(bar.id);
      handle.dataset.edge = edge;
      node.append(handle);
    }
  }

  // Bars carry no text: the left column stays put and already says whose each
  // row is. Writing it here as well would cover the neighbouring bars as soon as
  // two tasks overlap, which is the normal case.
  const draggable = editable && bar.draggable;
  if (!draggable) {
    node.classList.add('is-static');
    node.addEventListener('click', () => openDetail(bar.id));
    return node;
  }

  connectBarDrag(node, bar, model);
  return node;
}

/* ----------------------- a finger holds before it drags ---------------------- */

// How long a finger holds still before it picks up, and how far it may wander meanwhile (more is a
// scroll), are the kit's (HOLD_MS, SLOP, drag.js): the same hold as every row of every module.

// The bridge to Cronum Work's phone app, asked for the first time a bar is picked up, not on
// importing the chart: importing does nothing.
let native = null;

/**
 * What the hand feels when a bar is picked up. In the app, its own haptics: on an iPhone a web page
 * can't vibrate at all. Elsewhere, the browser's vibration, where there is one (Android).
 */
async function pickedUp() {
  native ??= import('../suite/native.js');
  const bridge = await native;
  if (!bridge.haptic('medium')) navigator.vibrate?.(8);
}

/**
 * A bar or a link being pulled is carried the way the kit's drags are (drag.js): while
 * `data-kit-dragging` is on the page, the view is not drawn again (redrawInPlace) and waits for
 * `kit-dragend`. Without it, a live notice arriving mid-drag —often the echo of the bar moved just
 * before— drew the chart anew under the finger: the bar being dragged was gone, its drop never
 * came, and the label with the date stayed on screen for good. `kit-dragstart` also tells the
 * frame that a finger near the edge is holding something, not opening the drawer. The kit has no
 * call of its own for it (its makeDraggable does it inside), so it is done here, the same way.
 */
const carrying = {
  start() {
    document.documentElement.setAttribute('data-kit-dragging', '');
    document.dispatchEvent(new CustomEvent('kit-dragstart', { detail: {} }));
    // Whatever becomes of the bar, letting go ends it: the view must never stay undrawn.
    const done = () => {
      window.removeEventListener('pointerup', done);
      window.removeEventListener('pointercancel', done);
      place.signal?.removeEventListener('abort', done);
      carrying.end();
    };
    window.addEventListener('pointerup', done, { signal: place.signal });
    window.addEventListener('pointercancel', done, { signal: place.signal });
    // Put away mid-drag (Cronum Work unmounted the window): the page must not stay carrying.
    place.signal?.addEventListener('abort', done, { once: true });
  },
  end() {
    if (!document.documentElement.hasAttribute('data-kit-dragging')) return;
    document.documentElement.removeAttribute('data-kit-dragging');
    document.dispatchEvent(new CustomEvent('kit-dragend'));
  },
};

/**
 * Waits for a finger to hold still on what it touched. If it moves first it is scrolling, and the
 * browser is let do it; if it lifts first it was a tap. Once it has held, `start` runs and the
 * page no longer scrolls under it until it lifts, so the drag gets every move. If the chart was
 * drawn again meanwhile, what it touched is no longer there and nothing is picked up.
 */
function afterHold(ev, { start, tap }) {
  const { pointerId, clientX: x0, clientY: y0 } = ev;
  const touched = ev.target;
  let held = false;
  const timer = setTimeout(() => {
    if (!touched.isConnected) { stop(); return; }
    held = true;
    pickedUp();
    start();
  }, HOLD_MS);
  const move = (e) => {
    if (e.pointerId !== pointerId || held) return;
    if (Math.hypot(e.clientX - x0, e.clientY - y0) > SLOP) stop();
  };
  const block = (e) => { if (held) e.preventDefault(); };
  const lift = (e) => {
    if (e.pointerId !== pointerId) return;
    const tapped = !held && e.type === 'pointerup';
    stop();
    if (tapped) tap?.();
  };
  function stop() {
    clearTimeout(timer);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', lift);
    window.removeEventListener('pointercancel', lift);
    document.removeEventListener('touchmove', block);
  }
  const { signal } = place;
  window.addEventListener('pointermove', move, { signal });
  window.addEventListener('pointerup', lift, { signal });
  window.addEventListener('pointercancel', lift, { signal });
  document.addEventListener('touchmove', block, { passive: false, signal });
}

/* ------------------------- linking by pulling an edge ------------------------ */

// Which kind of dependency comes out of joining each pair of edges. The table
// is the same idea as on the server: where the arrow leaves and where it enters.
const TYPE_BY_EDGES = {
  'end>start': 'FS',
  'start>start': 'SS',
  'end>end': 'FF',
  'start>end': 'SF',
};

/**
 * Pulling one edge of a bar to another bar creates the dependency.
 *
 * A rubber band is drawn while dragging, in the same layer as the real arrows,
 * so that what is about to be created looks like what will stay. On drop, it
 * looks at what is under the pointer: if it is another handle, its two edges
 * decide the kind; if it is the body of another bar, it is taken as "starts
 * when this one ends", which is what is wanted ninety per cent of the time.
 *
 * However it ends —on another bar, on nothing, on the same bar, or refused by the server (a
 * cycle, a link already there)— nothing of it stays: the chart may not be drawn again after it.
 */
function connectLinking(body) {
  const svg = body.querySelector('.gantt__arrows');
  let band = null;
  let origin = null;
  // The pointer pulling the link: another finger on the chart meanwhile is none of its business.
  let pointer = null;

  const pointOf = (ev) => {
    const box = body.getBoundingClientRect();
    return { x: ev.clientX - box.left, y: ev.clientY - box.top };
  };

  body.addEventListener('pointerdown', (ev) => {
    const handle = ev.target.closest?.('.gantt__handle');
    if (!handle || ev.button !== 0 || band) return;
    // The handle is inside its bar, so the bar heard this press first, and left it to this
    // (connectBarDrag). Stopped here so that nothing above it takes it too: the chart's pan.
    ev.stopPropagation();

    const begin = () => {
      origin = { id: asId(handle.dataset.task), edge: handle.dataset.edge };
      pointer = ev.pointerId;
      const from = pointOf(ev);
      band = document.createElementNS(SVG, 'path');
      band.setAttribute('class', 'gantt__rubber-band');
      band.dataset.from = `${from.x},${from.y}`;
      band.setAttribute('d', `M${from.x},${from.y} L${from.x},${from.y}`);
      svg.append(band);
      body.classList.add('is-linking');
      carrying.start();
      try { body.setPointerCapture(ev.pointerId); } catch { /* pointer released */ }
    };
    // A finger only pulls a link after holding the handle still: on a phone the handles are
    // always shown, and a swipe that began on one drew links instead of scrolling.
    if (ev.pointerType === 'touch') {
      afterHold(ev, { start: begin, tap: () => openDetail(asId(handle.dataset.task)) });
      return;
    }
    ev.preventDefault();
    begin();
  });

  body.addEventListener('pointermove', (ev) => {
    if (!band || ev.pointerId !== pointer) return;
    const [x0, y0] = band.dataset.from.split(',');
    // Both boxes measured before anything is written: measuring the canvas after drawing the band
    // made the browser lay the chart out again on every move.
    const p = pointOf(ev);
    const box = canvas()?.getBoundingClientRect();
    band.setAttribute('d', `M${x0},${y0} L${p.x},${p.y}`);
    if (box) scrollAtEdge(ev, box);
  });

  // A project of months does not fit on screen, so linking two distant tasks
  // would mean dropping, scrolling and starting over. When the pointer comes
  // near an edge, the canvas moves by itself.
  const EDGE = 48;
  const STEP = 14;
  // Asked when it is needed: the body goes into the canvas after this is connected, so asked
  // here it was always none, and the edge never scrolled.
  const canvas = () => body.parentElement;
  function scrollAtEdge(ev, box) {
    if (ev.clientX < box.left + EDGE) canvas().scrollLeft -= STEP;
    else if (ev.clientX > box.right - EDGE) canvas().scrollLeft += STEP;
  }

  const drop = async (ev) => {
    if (!band || ev.pointerId !== pointer) return;
    const source = origin;
    band.remove();
    band = null;
    origin = null;
    pointer = null;
    body.classList.remove('is-linking');
    carrying.end();
    try { body.releasePointerCapture(ev.pointerId); } catch { /* already released */ }
    // Taken away by the browser (cancelled, or the capture lost without a pointerup), it links
    // nothing to whatever happens to be under it.
    if (ev.type !== 'pointerup') return;

    // With the pointer captured, ev.target is always the container: you have
    // to ask by coordinates what was really underneath.
    const under = document.elementFromPoint(ev.clientX, ev.clientY);
    const handle = under?.closest?.('.gantt__handle');
    const bar = under?.closest?.('.gantt__bar');
    if (!bar) return;

    const target = asId(bar.dataset.task);
    if (!target || target === source.id) return;
    const targetEdge = handle ? handle.dataset.edge : 'start';

    await createDependency({
      predecessor_id: source.id,
      successor_id: target,
      type: TYPE_BY_EDGES[`${source.edge}>${targetEdge}`] || 'FS',
    });
  };

  body.addEventListener('pointerup', drop);
  body.addEventListener('pointercancel', drop);
  // Only the body's own capture: a finger's goes first to the handle it touched, and when the
  // body takes it the handle's loss bubbles up here, just as the link begins.
  body.addEventListener('lostpointercapture', (ev) => { if (ev.target === body) drop(ev); });
}

/**
 * Dragging a bar: the body moves the whole task and the edges change only one
 * of the two dates. While dragging only the div moves; the date is not saved
 * until the drop, so a half-done drag leaves nothing written and the server
 * receives a single request.
 *
 * What the bar shows while it goes is drawn once per frame, not once per move of the pointer: a
 * mouse sends several moves per frame, and each one wrote the bar's place, measured the label and
 * wrote it again. Now a move only notes where the pointer is, and the next frame draws the last
 * one. The bar is carried with `translate`, which moves it without a layout (its `left` needed
 * one on every move); its width changes only when the day under the pointer does, and so do the
 * label's text and the bar's own arrows, which now follow it.
 */
function connectBarDrag(node, bar, model) {
  let mode = null;
  let startX = 0;
  let dragged = false;
  // Created on the first drag, not with every bar of every drawing: most bars are never dragged.
  let notice = null;
  // The last move noted, and the frame that will draw it.
  let lastMove = null;
  let frame = 0;
  // The days the bar shows now; null before the first frame of a drag.
  let shownDays = null;
  // The bar's arrows, found when it is picked up: [{ path, d, type, from, to }].
  let links = [];
  const duration = daysBetween(bar.start_date, bar.end_date) + 1;
  const signed = numberFormat({ signDisplay: 'exceptZero' });

  /**
   * How many days it has moved, without letting the drag turn the bar inside
   * out. That used to be allowed and an error notice popped up on drop; now the
   * bar simply stops shrinking at one day, which is what you see.
   */
  const daysOf = (ev) => {
    const days = daysDragged(ev.clientX - startX, model.zoom);
    if (mode === 'start') return Math.min(days, duration - 1);
    if (mode === 'end') return Math.max(days, -(duration - 1));
    return days;
  };

  /**
   * Which date is left if dropped here.
   *
   * It is the whole reason this label exists: at the week or month scale one
   * column is several days, and while dragging there is no way to know which
   * one you have landed on. The weekday goes first because it is the first
   * thing you look at to decide whether the date works.
   */
  const tell = (ev, days) => {
    notice ??= floatingNotice();
    if (mode === 'move') {
      const start = addDays(bar.start_date, days);
      const until = duration === 1
        ? t('gantt.drag.shift', { n: Math.abs(days), days: signed.format(days) })
        : t('gantt.drag.until', { date: dateWithWeekday(addDays(bar.end_date, days)) });
      // Dragging a phase moves everything it holds. It is said, because it is
      // the difference between moving a task and moving half the plan.
      notice.show(ev, dateWithWeekday(start),
        bar.kind === 'phase' ? t('gantt.drag.withParts', { detail: until }) : until);
      return;
    }
    const left = duration + (mode === 'end' ? days : -days);
    const date = mode === 'start'
      ? addDays(bar.start_date, days) : addDays(bar.end_date, days);
    notice.show(ev, dateWithWeekday(date), t('gantt.drag.duration', { n: left }));
  };

  /** Where the bar is with `days` moved, in the model's pixels: { x, width }. */
  const spanOf = (days) => {
    const step = days * model.dayWidth;
    if (mode === 'move') return { x: bar.x + step, width: bar.width };
    if (mode === 'start') {
      const width = Math.max(model.dayWidth, bar.width - step);
      return { x: bar.x + bar.width - width, width };
    }
    return { x: bar.x, width: Math.max(model.dayWidth, bar.width + step) };
  };

  /** The bar drawn `days` away, with its arrows: only writes, nothing measured. */
  const carry = (days) => {
    const span = spanOf(days);
    const dx = span.x - bar.x;
    node.style.translate = dx ? `${dx}px 0` : '';
    if (mode !== 'move') node.style.width = `${span.width}px`;
    if (!links.length) return;
    const moved = { ...bar, x: span.x, width: span.width };
    // Round the other bars, with this one where it is now; apart from the other arrows only once
    // let go, when the chart is drawn again.
    const others = model.bars.map((b) => (b === bar ? moved : b));
    for (const link of links) {
      const from = link.from === bar ? moved : link.from;
      const to = link.to === bar ? moved : link.to;
      link.path.setAttribute('d', linkPath(link.type, from, to, model.rowHeight, others));
    }
  };

  /** Back where it was drawn: a drag let go without moving it, or taken away. */
  const putBack = () => {
    node.style.translate = '';
    node.style.width = `${bar.width}px`;
    for (const link of links) link.path.setAttribute('d', link.d);
  };

  /** The frame's drawing of the last move: the label follows the pointer, the rest goes by days. */
  const paint = () => {
    frame = 0;
    const ev = lastMove;
    if (!mode || !ev) return;
    const days = daysOf(ev);
    // Everything here writes; the label measures itself only before this frame's writes.
    notice?.measure();
    if (days === shownDays) {
      notice?.follow(ev);
      return;
    }
    shownDays = days;
    tell(ev, days);
    carry(days);
  };

  /** The arrows that join this bar to others, and the bars at their other end. */
  const findLinks = () => {
    const svg = node.parentElement?.querySelector(':scope > .gantt__arrows');
    // A phase's arrows don't exist (they go between parts), and its parts don't move until it
    // is dropped: nothing follows it.
    if (!svg || bar.kind === 'phase') return [];
    const mine = model.arrows.filter((a) => a.predecessor_id === bar.id || a.successor_id === bar.id);
    if (!mine.length) return [];
    const bars = new Map(model.bars.map((b) => [b.id, b]));
    const paths = new Map([...svg.querySelectorAll('path[data-dep]')].map((p) => [p.dataset.dep, p]));
    return mine.map((a) => ({
      path: paths.get(String(a.id)),
      d: a.d,
      type: a.type,
      from: bars.get(a.predecessor_id),
      to: bars.get(a.successor_id),
    })).filter((link) => link.path && link.from && link.to);
  };

  // On a short bar, two fixed grip zones eat the whole centre and it can no
  // longer be moved: it can only be stretched. Below a certain width resizing
  // is given up and the bar only moves; to change the duration there is the
  // panel, or zooming in.
  const grip = Math.min(GRIP, Math.floor(bar.width / 4));
  // A fingertip covers far more than seven pixels: held near an end, the bar stretches; the
  // linking handles sit outside it (styles.css), with a mouse too, so they never cover it.
  const touchGrip = Math.min(TOUCH_GRIP, Math.floor(bar.width / 3.5));

  const zoneOf = (ev) => {
    const edge = ev.pointerType === 'touch' ? touchGrip : grip;
    if (!bar.resizable || edge < 3) return 'move';
    const inside = ev.clientX - node.getBoundingClientRect().left;
    if (inside <= edge) return 'start';
    if (inside >= bar.width - edge) return 'end';
    return 'move';
  };

  node.dataset.zone = 'move';
  node.addEventListener('pointermove', (ev) => {
    if (mode) return;
    // Written only when it changes: writing it on every move made the next move's measuring
    // work the style out again.
    const zone = zoneOf(ev);
    if (node.dataset.zone !== zone) node.dataset.zone = zone;
  });

  node.addEventListener('pointerdown', (ev) => {
    // A press on one of its handles pulls a link (connectLinking), and the handle is a child of the
    // bar, so it comes here first. Taken here too, it left the bar picked up when the link was
    // let go over nothing: hovering stretched it with no button pressed, and a pointerup that
    // later landed on it saved dates nobody had asked for.
    if (ev.button !== 0 || ev.target.closest?.('.gantt__handle')) return;
    const begin = () => {
      mode = zoneOf(ev);
      startX = ev.clientX;
      dragged = false;
      shownDays = null;
      lastMove = null;
      links = findLinks();
      try { node.setPointerCapture(ev.pointerId); } catch { /* pointer already released */ }
      node.classList.add('is-dragging');
      carrying.start();
    };
    // A finger swiping across the chart to look at it went through bars on its way, and each
    // one it started on moved or stretched. Now a finger picks a bar up only after holding it
    // still for a moment, and says so with the date it would land on; a swipe scrolls, a tap opens.
    if (ev.pointerType === 'touch') {
      afterHold(ev, { start: () => { begin(); shownDays = 0; tell(ev, 0); }, tap: () => openDetail(bar.id) });
      return;
    }
    begin();
    ev.preventDefault();
  });

  node.addEventListener('pointermove', (ev) => {
    if (!mode) return;
    // Only noted here; the next frame draws it (paint).
    lastMove = ev;
    if (daysOf(ev) !== 0) dragged = true;
    frame ||= requestAnimationFrame(paint);
  });

  const drop = async (ev) => {
    if (!mode) return;
    const current = mode;
    const days = daysOf(ev);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    lastMove = null;
    notice?.remove();
    mode = null;
    node.classList.remove('is-dragging');
    try { node.releasePointerCapture(ev.pointerId); } catch { /* already released */ }

    // Taken away by the browser (a scroll, a call coming in, the capture lost): put back, and
    // nothing opens.
    if (ev.type !== 'pointerup') {
      putBack();
      carrying.end();
      return;
    }

    if (!dragged || days === 0) {
      // It was a click, not a drag.
      putBack();
      carrying.end();
      openDetail(bar.id);
      return;
    }

    // Where it was let go, which the last frame may not have drawn yet. It stays there until the
    // server answers and the chart is drawn again, once, with what the server says.
    mode = current;
    carry(days);
    mode = null;

    // A phase is not moved by writing dates on it: its own come from its parts,
    // so what moves is the whole block and it comes out of it again.
    if (bar.kind === 'phase') {
      carrying.end();
      await shiftTask(bar.id, days);
      return;
    }

    // No checks for reversed dates: `daysOf` does not let it get that far.
    // It used to, and the drag ended in an error notice after having moved the
    // bar across the screen; now it stops where it should and you see it.
    const changes = {};
    if (current === 'move') {
      changes.start_date = addDays(bar.start_date, days);
      changes.end_date = addDays(bar.end_date, days);
    } else if (current === 'start') {
      changes.start_date = addDays(bar.start_date, days);
    } else {
      changes.end_date = addDays(bar.end_date, days);
    }
    // The task takes its new dates before the drag ends: a drawing that waited for the end of
    // the drag (a live notice that came meanwhile) then draws it where it was dropped.
    const saved = updateTask(bar.id, changes, { shown: true });
    carrying.end();
    await saved;
  };

  node.addEventListener('pointerup', drop);
  node.addEventListener('pointercancel', drop);
  // The capture lost without a pointerup first (it comes after one when the drag ends well). The
  // bar's own only: a finger's capture starts on what it touched, which may be the bar's done
  // part, and when the bar takes it that part's loss bubbles up here, as the drag begins.
  node.addEventListener('lostpointercapture', (ev) => { if (ev.target === node) drop(ev); });
}

/* --------------------------------- helpers --------------------------------- */

/** A group of pills that remembers its choice between sessions. */
function settingGroup({ key, label, options, fallback, onChange, onPick }) {
  const current = localStorage.getItem(key) || fallback;
  const group = el('div', { class: 'zoom', role: 'group', 'aria-label': label });
  for (const [value, text] of options) {
    group.append(el('button', {
      class: 'kit-chip kit-chip--large',
      'aria-pressed': String(value === current),
      text,
      onClick: () => {
        localStorage.setItem(key, value);
        onPick?.(value);
        onChange();
      },
    }));
  }
  return group;
}

export const savedRowHeight = () => {
  const saved = localStorage.getItem(ROW_HEIGHT_KEY);
  return ROW_HEIGHTS[saved] ? saved : 'normal';
};

export const weekendsShown = () => localStorage.getItem(WEEKENDS_KEY) !== 'no';

/** Scale, row height and weekend highlighting. */
export function zoomBar(onChange) {
  return append(el('div', { class: 'gantt__settings' }),
    settingGroup({
      key: ZOOM_KEY,
      label: t('gantt.scale'),
      options: [['day', t('fields.days')], ['week', t('fields.weeks')],
        ['month', t('gantt.zoom.month')]],
      fallback: 'week',
      onChange,
      onPick: recenterOnToday,
    }),
    settingGroup({
      key: ROW_HEIGHT_KEY,
      label: t('gantt.rowHeight'),
      options: [['compact', '▁'], ['normal', '▃'], ['roomy', '▆']],
      fallback: 'normal',
      onChange,
    }),
    el('button', {
      class: 'kit-chip kit-chip--large',
      'aria-pressed': String(weekendsShown()),
      text: t('gantt.weekends'),
      title: t('gantt.weekendsHint'),
      onClick: () => {
        localStorage.setItem(WEEKENDS_KEY, weekendsShown() ? 'no' : 'yes');
        onChange();
      },
    }));
}
