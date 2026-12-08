/**
 * A project's public page (shared.html): what its owner's link shows to anyone, without an
 * account and read only (server/public-page.js says what the server gives it, and what never).
 *
 * For someone looking from outside it reads as a roadmap: the project and where it stands (its
 * name, whose it is, how far it has come, its target date); then its timeline, one bar for each
 * phase and loose task across the project's days, with today and the target marked; then each
 * phase with its tasks, in the tree the app has, each with its dates, whether it is done or late,
 * and a milestone as a diamond. Nothing scrolls sideways: the timeline's bars are shares of its width.
 *
 * It needs nothing of the app: no session, no service worker, no device copy, no frame. Its texts
 * are Projects' (public/i18n, `shared.*`, and the app's own words for states and metrics), in the
 * visitor's language.
 *
 * The page around the roadmap is the kit's (suite/public-frame.js): reading it by its token, the
 * bar over it and the foot under it, a page that isn't there, and embedded in another site
 * (`&embed=1`, the code its owner copies from modals.js, or any frame at all) the roadmap without
 * the bar and the foot when the owner's plan has `embed` (Pro), a small card with the way to the
 * page itself when it hasn't, so framing the plain link of a Free project shows nothing of it.
 */
import { el } from '../suite/dom.js';
import { t, numberFormat, shortDate } from '../suite/i18n.js';
import { startPublicPage } from '../suite/public-frame.js';
// When it was finished or updated, as the app's trash says its days: nothing of the app comes with it.
import { dayOfStamp } from './labels.js';

/* --------------------------------- dates --------------------------------- */

/** Days from one YYYY-MM-DD day to another (b − a). */
const daysBetween = (a, b) => Math.round((Date.UTC(...ymd(b)) - Date.UTC(...ymd(a))) / 86400000);
function ymd(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return [y, m - 1, d];
}

/** "14 Mar", or "14 Mar 2027" when it isn't this year: the kit's short date. */
const dayOf = (iso) => shortDate(iso);

/** A task's days: one for a milestone or a one-day task, "start – end" for the rest. */
function spanOf(task) {
  if (!task.start_date && !task.end_date) return '';
  if (task.milestone || !task.start_date || !task.end_date || task.start_date === task.end_date) {
    return dayOf(task.end_date || task.start_date);
  }
  return t('gantt.bar.range', { start: dayOf(task.start_date), end: dayOf(task.end_date) });
}

/** "45 %" or "45%", as the language writes it. */
const percent = (n) => numberFormat({ style: 'percent' }).format((Number(n) || 0) / 100);

/* --------------------------------- parts --------------------------------- */

const progressBar = (pct, cls = '') => el('span', { class: `sp-progress ${cls}`, role: 'presentation' },
  el('span', { class: 'sp-progress__fill', style: { width: `${Math.max(0, Math.min(100, Number(pct) || 0))}%` } }));

/** A number and what it says, big and small. */
const stat = (value, label, note = null) => el('li', { class: 'sp-stat' },
  el('strong', { class: 'sp-stat__n', text: value }),
  el('span', { class: 'sp-stat__label', text: label }),
  note ? el('span', { class: 'sp-stat__note', text: note }) : null);

/** Where it stands: a finished, paused or archived project says so; an active one needs nothing. */
function badge(project) {
  if (project.status === 'done') {
    return el('span', { class: 'sp-badge is-done', text: project.finished_at
      ? t('shared.finished', { date: dayOfStamp(project.finished_at) }) : t('dialog.project.statuses.done') });
  }
  if (project.status === 'paused' || project.status === 'archived') {
    return el('span', { class: 'sp-badge is-paused', text: t(`dialog.project.statuses.${project.status}`) });
  }
  return null;
}

function hero(data) {
  const { project } = data;
  const finished = project.status === 'done' || project.status === 'archived';
  const target = project.end_date;
  return el('header', { class: 'sp-hero' },
    el('div', { class: 'sp-hero__mark', 'aria-hidden': 'true' },
      project.icon ? el('span', { class: 'sp-hero__icon', text: project.icon }) : el('span', { class: 'sp-hero__dot' })),
    el('h1', { class: 'sp-hero__name', text: project.name }),
    el('p', { class: 'sp-hero__by' },
      project.owner ? el('span', { text: t('shared.by', { name: project.owner }) }) : null,
      project.updated_at ? el('span', { text: t('shared.updated', { date: dayOfStamp(project.updated_at) }) }) : null),
    badge(project),
    el('div', { class: 'sp-hero__progress' }, progressBar(project.progress, 'sp-progress--big')),
    el('ul', { class: 'sp-stats' },
      stat(percent(project.progress), t('project.metric.progress')),
      stat(t('project.metric.tasksValue', { done: project.done_count, total: project.total }), t('shared.tasksDone')),
      target ? stat(dayOf(target), t('project.metric.target'),
        !finished && project.slip > 0 ? t('project.slip', { n: project.slip }) : null) : null,
      !finished && project.overdue_count ? stat(String(project.overdue_count), t('project.metric.overdue')) : null));
}

/**
 * The timeline: one row for each phase and loose task (the tree's first level), its bar across the
 * project's days, filled as far as it is done; a milestone is a diamond on its day. Today and the
 * target date are lines across every row. Left out when nothing at that level has dates.
 */
function timeline(data) {
  const roots = data.tasks.filter((task) => task.depth === 0 && (task.start_date || task.end_date));
  if (!roots.length) return null;
  const days = roots.flatMap((task) => [task.start_date, task.end_date]).filter(Boolean);
  if (data.project.end_date) days.push(data.project.end_date);
  days.sort();
  const first = days[0];
  const last = days[days.length - 1];
  // At least a week wide, so that a project of one day isn't a single bar across everything.
  const total = Math.max(7, daysBetween(first, last) + 1);
  const at = (iso) => (daysBetween(first, iso) / total) * 100;
  const inside = (iso) => iso && iso >= first && daysBetween(first, iso) < total;

  const line = (iso, cls, label) => (inside(iso)
    ? el('span', { class: `sp-tl__line ${cls}`, style: { left: `${at(iso) + 50 / total}%` }, title: `${label} · ${dayOf(iso)}` })
    : null);

  const row = (task) => {
    const start = task.start_date || task.end_date;
    const end = task.end_date || task.start_date;
    const left = at(start);
    const width = Math.max(100 / total, ((daysBetween(start, end) + 1) / total) * 100);
    const mark = task.milestone
      ? el('span', { class: `sp-tl__diamond${task.done ? ' is-done' : ''}`, style: { left: `${left + 50 / total}%` } })
      : el('span', {
        class: `sp-tl__bar${task.done ? ' is-done' : ''}${task.state === 'overdue' ? ' is-late' : ''}`,
        style: { left: `${left}%`, width: `${Math.min(width, 100 - left)}%` },
      }, el('span', { class: 'sp-tl__fill', style: { width: `${task.done ? 100 : task.progress}%` } }));
    return el('li', { class: 'sp-tl__row' },
      el('span', { class: 'sp-tl__label' },
        el('span', { class: 'sp-tl__title', text: task.title }),
        el('span', { class: 'sp-tl__dates', text: spanOf(task) })),
      // Today and the target cross every row's track at the same share of it.
      el('span', { class: 'sp-tl__track', 'aria-hidden': 'true' }, mark,
        line(data.today, 'is-today', t('shared.today')),
        line(data.project.end_date, 'is-target', t('project.metric.target'))));
  };

  return el('section', { class: 'sp-section sp-tl', 'aria-labelledby': 'sp-tl' },
    el('h2', { class: 'sp-section__title', id: 'sp-tl', text: t('shared.timeline') }),
    el('div', { class: 'sp-tl__panel' },
      el('div', { class: 'sp-tl__ends', 'aria-hidden': 'true' },
        el('span', { text: dayOf(first) }), el('span', { text: dayOf(last) })),
      el('ol', { class: 'sp-tl__rows' }, ...roots.map(row)),
      el('p', { class: 'sp-tl__legend', 'aria-hidden': 'true' },
        inside(data.today) ? el('span', { class: 'sp-tl__key is-today', text: t('shared.today') }) : null,
        inside(data.project.end_date) ? el('span', { class: 'sp-tl__key is-target', text: t('project.metric.target') }) : null)));
}

/** How a task stands, in the app's words, when there is something to say: in progress or late. */
function stateChip(task) {
  if (task.done || task.phase) return null;
  if (task.state === 'overdue') return el('span', { class: 'sp-chip is-late', text: t('task.state.overdue') });
  if (task.state === 'in_progress' || task.state === 'at_risk') return el('span', { class: 'sp-chip is-now', text: t('task.state.in_progress') });
  return null;
}

/** One task of a phase's list: its mark (done, open, a milestone's diamond), its title and its days. */
function item(task, base) {
  const depth = Math.max(0, task.depth - base);
  const mark = task.milestone
    ? el('span', { class: `sp-task__diamond${task.done ? ' is-done' : ''}`, 'aria-hidden': 'true' })
    : el('span', { class: `sp-task__check${task.done ? ' is-done' : ''}`, 'aria-hidden': 'true' });
  const status = task.done ? t('task.state.done') : task.milestone ? t('shared.milestone') : null;
  return el('li', {
    class: `sp-task${task.done ? ' is-done' : ''}${task.phase ? ' is-phase' : ''}`,
    style: { '--depth': String(depth) },
  },
  mark,
  el('div', { class: 'sp-task__body' },
    el('span', { class: 'sp-task__title' },
      status ? el('span', { class: 'sp-visually-hidden', text: `${status}: ` }) : null, task.title),
    el('span', { class: 'sp-task__meta' },
      spanOf(task) ? el('time', { datetime: task.end_date || task.start_date, text: spanOf(task) }) : null,
      task.milestone ? el('span', { class: 'sp-chip', text: t('shared.milestone') }) : null,
      stateChip(task),
      task.phase ? el('span', { class: 'sp-task__pct', text: percent(task.progress) }) : null)),
  task.phase ? progressBar(task.progress, 'sp-progress--small') : null);
}

/**
 * The phases and their tasks: each phase (a task of the first level with parts) a card with its
 * days, progress and how many of its tasks are done, its parts in the tree under it; the loose
 * tasks between phases go together in a card of their own, without a heading.
 */
function phases(data) {
  const groups = [];
  for (const task of data.tasks) {
    if (task.depth === 0 && task.phase) groups.push({ phase: task, items: [] });
    else if (task.depth === 0) {
      if (!groups.at(-1) || groups.at(-1).phase) groups.push({ phase: null, items: [] });
      groups.at(-1).items.push(task);
    } else if (groups.at(-1)) groups.at(-1).items.push(task);
  }
  const card = ({ phase, items }) => {
    const leaves = items.filter((task) => !task.phase);
    return el('article', { class: `sp-phase${phase?.done ? ' is-done' : ''}${phase ? '' : ' is-loose'}` },
      phase ? el('header', { class: 'sp-phase__head' },
        el('div', { class: 'sp-phase__top' },
          el('h3', { class: 'sp-phase__title' },
            phase.done ? el('span', { class: 'sp-phase__done', 'aria-hidden': 'true', text: '✓' }) : null, phase.title),
          el('span', { class: 'sp-phase__pct', text: percent(phase.progress) })),
        el('div', { class: 'sp-phase__meta' },
          spanOf(phase) ? el('span', { text: spanOf(phase) }) : null,
          leaves.length ? el('span', { text: t('shared.phaseTasks', { done: leaves.filter((x) => x.done).length, total: leaves.length }) }) : null,
          phase.state === 'overdue' ? el('span', { class: 'sp-chip is-late', text: t('task.state.overdue') }) : null),
        progressBar(phase.progress)) : null,
      items.length ? el('ul', { class: 'sp-tasks' }, ...items.map((task) => item(task, phase ? 1 : 0))) : null);
  };
  return el('section', { class: 'sp-section sp-phases', 'aria-labelledby': 'sp-phases' },
    el('h2', { class: 'sp-section__title', id: 'sp-phases', text: t('shared.phases') }),
    data.tasks.length
      ? el('div', { class: 'sp-phases__list' }, ...groups.map(card))
      : el('p', { class: 'sp-empty', text: t('project.empty.title') }));
}

/* --------------------------------- start --------------------------------- */

startPublicPage({
  key: 'project',
  icon: 'icons/favicon.svg?v=2',
  words: { brand: 'shared.bar.brand', pitch: 'shared.bar.pitch', made: 'shared.made', makeYours: 'shared.makeYours' },
  draw(data, { page }) {
    if (/^#[0-9a-f]{6}$/i.test(data.project.color || '')) page.style.setProperty('--project', data.project.color);
    return [hero(data), timeline(data), phases(data)];
  },
});
