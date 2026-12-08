/**
 * Overview: all the projects on one timeline.
 *
 * It is for what you do not see looking at one project on its own: what
 * overlaps with what, which month is loaded and what gap is left free. Each
 * project is a bar; expanding it shows its tasks below, with the usual drawing.
 */
import { buildOverviewModel } from './gantt-model.js';
import { state, openProject, notify } from './store.js';
import { el, append, today, shortDate, itemRef } from './util.js';
import {
  zoomBar, savedZoom, savedRowHeight, ganttFrame, calendar, arrowLayer, keepScroll,
} from './gantt.js';
import { t, numberFormat } from '../suite/i18n.js';
import { keepSwipe } from '../suite/swipe.js';
import { blank } from '../suite/ui.js';
import { icon } from '../suite/icons.js';

const EXPANDED_KEY = 'projects.overview.expanded';

const expandedIds = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(EXPANDED_KEY) || '[]');
    return Array.isArray(saved) ? saved : [];
  } catch { return []; }
};

function toggleExpanded(id) {
  const open = new Set(expandedIds());
  if (open.has(id)) open.delete(id);
  else open.add(id);
  localStorage.setItem(EXPANDED_KEY, JSON.stringify([...open]));
  notify('main');
}

/* -------------------------------- rendering -------------------------------- */

export function renderOverview(container) {
  const projects = state.overview;
  if (!projects) {
    container.append(blank({ page: true, loading: true }));
    return;
  }
  if (!projects.length) {
    container.append(blank({ page: true, iconName: 'folder', title: t('overview.empty.title'), text: t('overview.empty.text') }));
    return;
  }

  container.append(el('div', { class: 'view-bar' },
    el('span', { class: 'kit-hint',
      text: t('overview.count', { n: projects.length }) }),
    el('div', { class: 'view-bar__scale' },
      el('span', { class: 'kit-hint', text: t('overview.scale') }),
      zoomBar(() => notify('main')))));

  // Same as in a project's chart: the frame goes in empty and is measured
  // before drawing, so that the calendar reaches the edge of the screen instead
  // of being cut off where the last project ends.
  const { list, canvas, dates, settle } = ganttFrame(container, { zoom: savedZoom(), cls: 'gantt--overview' });

  const model = buildOverviewModel(projects, {
    zoom: savedZoom(),
    today: today(),
    rowHeight: savedRowHeight(),
    expanded: expandedIds(),
    minWidth: canvas.clientWidth,
  });

  /* --- left column --- */
  const rows = el('ul', { class: 'gantt__rows' });
  for (const row of model.rows) {
    if (row.kind === 'project') {
      rows.append(el('li', {
        ...itemRef('project', row.id, row.title),
        class: 'gantt__row gantt__row--project',
        style: { height: `${row.height}px`, '--project-color': row.color },
      },
      el('button', {
        class: 'overview__toggle',
        'aria-label': row.expanded ? t('overview.collapse') : t('overview.expand'),
        title: row.expanded ? t('overview.hideTasks') : t('overview.showTasks'),
        onClick: () => toggleExpanded(row.id),
      }, icon(row.expanded ? 'chevron-down' : 'chevron')),
      el('button', {
        class: 'overview__name',
        title: t('overview.open', { title: row.title }),
        onClick: () => openProject(row.id),
      },
      el('span', { text: row.icon || '📁' }),
      el('span', { class: 'gantt__row-text', text: row.title })),
      el('span', { class: 'kit-hint',
        text: t('overview.doneOfTotal', { done: row.done ?? 0, total: row.total ?? 0 }) })));
    } else {
      rows.append(el('li', {
        ...itemRef('task', row.id, row.title),
        class: 'gantt__row gantt__row--nested',
        style: { height: `${row.height}px`, '--indent': `${(row.depth + 1) * 14}px` },
        title: row.title,
      }, el('span', { class: 'gantt__row-text', text: row.title })));
    }
  }
  // Rows only to open and to read: a finger across one does nothing, and never takes the window to
  // another module (rule 6 of the kit's web-kit.md). The chart's own `touch-action` (styles.css,
  // `.gantt *`) still wins over the kit's, so nothing that pans the chart changes.
  for (const line of rows.children) keepSwipe(line);
  list.append(rows);

  /* --- canvas --- */
  // The dates, weekends and day lines of the stretch in view only (gantt.js, calendar).
  const cal = calendar(model);

  const body = el('div', {
    class: 'gantt__body',
    style: { width: `${model.width}px`, height: `${model.height}px` },
  });

  // Striped by project, not by row: that way you see where each one starts and
  // ends even when it is expanded and takes ten rows. It goes below the
  // calendar, which is translucent, so that weekends show on both row tones.
  let striped = false;
  for (const row of model.rows) {
    if (row.kind === 'project') striped = !striped;
    if (!striped) continue;
    body.append(el('span', {
      class: 'gantt__row-band',
      style: { top: `${row.y}px`, height: `${row.height}px` },
    }));
  }
  body.append(cal.layer);

  if (model.todayX != null) {
    body.append(el('span', { class: 'gantt__today', style: { left: `${model.todayX}px` } }));
  }
  body.append(arrowLayer(model));

  for (const bar of model.bars) body.append(renderBar(bar));

  dates.append(cal.header);
  canvas.append(body);

  // On today the first time and with a new scale, and else where it was, as a project's chart: it
  // was put back on today on every drawing, and expanding a project or a colleague's change took
  // the person away from the months they were looking at.
  keepScroll(canvas, model);
  settle(model.width);
  cal.follow(canvas);
}

/* ---------------------------------- pieces --------------------------------- */

const range = (bar) =>
  t('gantt.bar.range', { start: shortDate(bar.start_date), end: shortDate(bar.end_date) });

function renderBar(bar) {
  if (bar.kind !== 'project') {
    return el('div', {
      ...itemRef('task', bar.id, bar.title),
      class: `gantt__bar gantt__bar--${bar.kind} state-${bar.state} is-static`,
      style: {
        left: `${bar.x}px`, top: `${bar.y}px`,
        width: `${bar.width}px`, height: `${bar.height}px`,
      },
      title: `${bar.title}\n${range(bar)}`,
    });
  }

  const pct = numberFormat({ style: 'percent', maximumFractionDigits: 0 })
    .format((bar.progress || 0) / 100);
  const node = el('div', {
    ...itemRef('project', bar.id, bar.title),
    class: `gantt__bar gantt__bar--project${bar.alert ? ' is-alert' : ''}`,
    style: {
      left: `${bar.x}px`, top: `${bar.y}px`,
      width: `${bar.width}px`, height: `${bar.height}px`,
      '--project-color': bar.color,
    },
    title: `${bar.title}\n${range(bar)}\n${t('overview.bar.progress', { pct })}`,
    onClick: () => openProject(bar.id),
  });
  return append(node,
    bar.progress > 0 ? el('span', {
      class: 'gantt__progress',
      style: { width: `${Math.min(100, bar.progress)}%` },
    }) : null,
    el('span', { class: 'overview__label', text: bar.title }));
}
