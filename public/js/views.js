/** Rendering of the sidebar, the main area and the detail panel. */
import {
  state, childrenOf, canEdit, canManage, openTask, notify,
  openNext, openOverview, openProject, openDetail, toggleOnlyMine,
  toggleTaskDone, toggledStatus, updateTask, deleteTask, createTask,
  createDependency, deleteDependency, moveTaskBy, siblingsOf, changePhase,
  acceptOffer, declineOffer, offerGone, offersOffline, openFound, mayDiscardTask, mayEditTask, ownerName, projectById,
  closeGoneTask, shownProject, unavailableView, orderProjects,
} from './store.js';
import {
  el, append, field, clear, shortDate, today, toast, itemRef, celebrate,
} from './util.js';
import { place, queryOf } from './place.js';
import { at } from '../suite/base.js';
import { navItem, navSection, navFold } from '../suite/shell.js';
import { makeDraggable, orderAfterDrop } from '../suite/drag.js';
import { icon } from '../suite/icons.js';
import { projectDialog, membersDialog, publicDialog, rescheduleDialog, trashDialog, trashProject } from './modals.js';
import {
  moreButton, switchRow, blank, saveState, stamps, avatar as kitAvatar, addBar as kitAddBar,
  searchTitle, searchResults, highlight,
} from '../suite/ui.js';
import { invitationCards } from '../suite/invitation.js';
import { renderGantt, zoomBar, recenterOnToday } from './gantt.js';
import { renderDashboard } from './dashboard.js';
import { renderBoard } from './board.js';
import { renderOverview } from './overview.js';
import { connectRowDrag } from './row-drag.js';
import { depthBelow, descendantsOf } from './tree-model.js';
import { redrawInPlace } from '../suite/drag.js';
import { rowSwipe, keepSwipe, trashAction } from '../suite/swipe.js';
import { filesBlock } from './attachments.js';
import {
  stateLabel, statusLabel, priorityLabel, dependencyLabel, lagText,
} from './labels.js';
import { t, numberFormat, listFormat } from '../suite/i18n.js';
import { linksRow } from '../suite/links.js';
import { frame } from './frame.js';
import { crocRow } from './croc.js';
import { asId, sameId, milestoneChange } from './offline-model.js';

/** List, board, chart or dashboard. Remembered between sessions, but it does not cross devices. */
const VIEW_KEY = 'projects.project-view';
const VIEWS = [
  ['list', 'project.views.list'],
  ['board', 'project.views.board'],
  ['gantt', 'project.views.gantt'],
  ['dashboard', 'project.views.dashboard'],
];
const projectView = () => {
  const saved = localStorage.getItem(VIEW_KEY);
  return VIEWS.some(([v]) => v === saved) ? saved : 'list';
};

/** The heading of each group of «Next», by the key the server sends. */
const GROUP_KEYS = {
  overdue: 'next.groups.overdue',
  blocked: 'next.groups.blocked',
  today: 'next.groups.today',
  this_week: 'next.groups.this_week',
  later: 'next.groups.later',
  undated: 'next.groups.undated',
};

/** A member's role, in words. */
const ROLE_KEYS = {
  owner: 'project.role.owner',
  manager: 'project.role.manager',
  member: 'project.role.member',
  viewer: 'project.role.viewer',
};

/** "45 %" or "45%", as the language writes it. */
const percent = (n) => numberFormat({ style: 'percent' }).format((Number(n) || 0) / 100);

/* ------------------------------ loose pieces ------------------------------ */

/** Someone's avatar: the kit's, with their initials and the colour they chose, the same in every module. */
const avatar = (user, title) => kitAvatar(user || '?', { size: 'small', title: title || user?.display_name || t('main.task.noAssignee') });

const progressBar = (pct, { cls = '', color = null } = {}) => el('span', {
  class: `progress ${cls}`,
  style: color ? { '--bar-color': color } : {},
}, el('span', {
  class: 'progress__fill',
  style: { width: `${Math.max(0, Math.min(100, pct))}%` },
}));

function datesOf(task) {
  // A milestone already carries the diamond in its title: repeating it here only adds noise.
  if (task.is_milestone && task.start_date) return shortDate(task.start_date);
  if (!task.start_date && !task.end_date) return '';
  if (task.start_date && task.end_date) {
    return task.start_date === task.end_date
      ? shortDate(task.start_date)
      : t('main.dates.range', { start: shortDate(task.start_date), end: shortDate(task.end_date) });
  }
  return task.end_date
    ? t('main.dates.until', { date: shortDate(task.end_date) })
    : t('main.dates.from', { date: shortDate(task.start_date) });
}

/* -------------------------------- sidebar --------------------------------- */

/**
 * The sidebar: the two views over every project, and the projects, with the
 * kit's entries (suite/shell.js). A project keeps its emoji and its colour,
 * a thin bar of its progress, and how many of its tasks are overdue. The
 * archived ones, folded at its end, open like any other. Nothing in it makes
 * anything: a new project and the trash are the kit's foot, under it (main.js).
 * On a phone the sidebar is a drawer, and choosing an entry closes it (the kit).
 */
export function renderSidebar() {
  // Drawn again whole on every change, kept where it was scrolled (redrawInPlace, drag.js).
  redrawInPlace(place.part('project-list'), drawSidebar);
}

/** How many tasks «Next» showed the last time it was drawn: its count in the sidebar, as every module counts its views. */
let nextCount = null;

function drawSidebar() {
  const container = place.part('project-list');
  clear(container);
  dragProjects(container);

  const active = state.view.kind;
  if (active === 'next' && !state.loading && !state.waiting) {
    nextCount = state.groups.reduce((sum, group) => sum + group.tasks.length, 0);
  }

  // Offers go first, before the views: they have to be answered for the project to show up at all
  // (the kit's cards, docs/web-kit.md rule 10). Without signal they stay in sight, their buttons
  // greyed out, with a line saying why. On a phone the drawer is closed: its ☰ says one waits.
  const offers = state.offers || [];
  // None is null: appended, a browser would write it as the word «null».
  const cards = invitationCards(offers.map(offerOf), { offline: offers.length > 0 && offersOffline() });
  if (cards) container.append(cards);
  frame()?.setMark?.(offers.length);

  container.append(
    // Every module counts its views: the tasks "Next" shows, the projects.
    navItem({ label: t('sidebar.next'), iconName: 'clock', count: nextCount || null, current: active === 'next', onClick: () => openNext() }),
    navItem({ label: t('sidebar.overview'), iconName: 'grid', count: state.projects.length || null, current: active === 'overview', onClick: () => openOverview() }),
    navSection(t('kit.usage.items.projects')));

  // While the start waits for the server (main.js) the projects aren't known, not none.
  if (!state.projects.length && !state.waiting) container.append(el('p', { class: 'projects-nav__empty', text: t('sidebar.empty') }));
  // In the order each person drags them to (dragProjects), the archived ones apart.
  if (state.projects.length) container.append(el('div', { class: 'projects-nav__list', 'data-projects-order': '' }, state.projects.map((project) => projectEntry(project))));

  // Folded until the person opens them (kept on the device), and open while one of them is the view.
  if (state.archived.length) {
    container.append(navFold({
      label: t('sidebar.archived'),
      key: 'projects.archived.open',
      keep: active === 'project' && state.archived.some((p) => sameId(p.id, state.view.id)),
      children: state.archived.map((project) => projectEntry(project, { archived: true })),
    }));
  }
}

/**
 * A project's entry in the sidebar, the kit's (navItem): its emoji as wide as a view's icon, the
 * kit's shared mark (whose it is, in its words, when it is someone else's), its name told to a
 * pointer, a thin bar of its progress under the name, and how many of its tasks are overdue. An
 * archived one is finished: what is overdue in it no longer calls for anything. A right-click or
 * a long press opens its «…» (projectMenuItems); a long press that picked it up is a drag
 * (dragProjects), and let go where it was, the menu too.
 */
function projectEntry(project, { archived = false } = {}) {
  const isActive = state.view.kind === 'project' && sameId(state.view.id, project.id);
  const sharedOut = (project.members || []).some((m) => m.user_id !== project.owner_id);
  const ref = itemRef('project', project.id, project.name);
  const overdue = project.overdue_count && !archived ? project.overdue_count : null;
  return navItem({
    label: project.name,
    title: project.name,
    emoji: project.icon || '📁',
    count: overdue,
    countTitle: overdue ? t('sidebar.overdue', { n: overdue }) : null,
    // Its name over the bar of its progress, in the same line's height as every entry.
    under: progressBar(project.progress, { color: project.color }),
    current: isActive,
    className: 'projects-nav__project',
    // Its colour, for the Clean look's dot in place of the emoji (styles.css).
    style: project.color ? { '--project-color': project.color } : null,
    shared: !project.is_mine ? { owner: ownerName(project) || '?' } : sharedOut ? true : null,
    // The project as Cronum Work's links name it; `project`, what a drag in the sidebar moves.
    data: { ref: ref['data-ref'], title: ref['data-title'], project: archived ? null : project.id },
    menu: () => projectMenuItems(isActive ? shownProject() || project : project),
    onClick: () => openProject(project.id),
  });
}

/** What the sidebar's drag of projects is bound to: its box, drawn again in place (redrawInPlace) and kept. */
let dragged = null;

/**
 * The sidebar's projects, put in order by dragging them: each person's own
 * order, sent as it is dropped (store.js orderProjects). Not the archived ones, folded apart.
 */
function dragProjects(container) {
  if (dragged?.container === container) return;
  dragged?.drag.destroy();
  const idsNow = () => [...container.querySelectorAll('[data-projects-order] > [data-project]')].map((node) => node.dataset.project);
  const nameOf = (node) => node.querySelector('.kit-nav__label')?.textContent || '';
  const plan = (node, target, zone) => orderAfterDrop(idsNow(), node.dataset.project, target.dataset.project, zone);
  dragged = {
    container,
    drag: makeDraggable(container, {
      items: '[data-projects-order] > [data-project]',
      targets: '[data-projects-order] > [data-project]',
      zones: () => 'between',
      label: nameOf,
      check: (node, target, { zone }) => (plan(node, target, zone)
        ? { ok: true, text: t(zone === 'before' ? 'kit.dropBefore' : 'kit.dropAfter', { name: nameOf(target) }) }
        : { ok: false, text: t('sidebar.dropHere') }),
      onDrop: (node, target, { zone }) => {
        const order = plan(node, target, zone);
        if (!order) return;
        if (zone === 'before') target.before(node);
        else target.after(node);
        orderProjects(order).catch((err) => toast(err.message, { error: true }));
      },
    }),
  };
}

/**
 * A place in someone else's project offered to this person, with its two
 * answers. Being added is being offered, as a shared list in Tasks: until it is
 * accepted, nothing of the project shows nor reaches them, so all this says is
 * what it is called, who offers it and with what role. One that is gone meanwhile (taken back, or
 * its project deleted: 404) leaves at once, saying so (store.js dropOffer). Without signal its
 * buttons are greyed out (the kit's card) and pressing does nothing. The kit's card (suite
 * invitation.js), as in every module, with the role in Projects' words.
 */
function offerOf(offer) {
  const respond = async (action) => {
    if (offersOffline()) {
      notify('sidebar');
      return;
    }
    try { await action(offer.id); } catch (err) {
      toast(offerGone(err) ? t('errors.no_pending_invitation') : err.message, { error: true });
    }
  };
  return {
    from: offer.from, name: offer.name, icon: offer.icon || '📁', color: offer.color || null,
    detail: t('offers.role', { role: t(ROLE_KEYS[offer.role] || 'project.role.member') }),
    onAccept: () => respond(acceptOffer),
    onDecline: () => respond(declineOffer),
  };
}

/* ---------------------------------- main ---------------------------------- */

/** The view the main part last showed: another one starts at its top, the same one keeps its place. */
let drawnView = null;

/**
 * The view, drawn again whole on every change. The kit keeps it still meanwhile
 * (redrawInPlace, drag.js): scrolled where it was, so a drop or a live notice
 * doesn't take the tree back to its top, and left alone while a row is carried,
 * so the rows and the gap under the pointer stay; it is drawn once it is let go.
 */
export function renderMain() {
  const main = place.part('main');
  const view = `${state.view.kind}:${state.view.id ?? ''}`;
  if (view !== drawnView) {
    drawnView = view;
    main.scrollTop = 0;
    // And a chart at today: the place it kept sideways was the last view's, a calendar of other
    // dates, and opening another project in the Gantt landed where it had no bars.
    recenterOnToday();
  }
  redrawInPlace(main, () => drawMain(main));
}

/**
 * The open task's row says so, in the list, the board or the chart beside the detail: a list's or a
 * board's row is the kit's (`aria-current`, its soft background, rule 17 of its web-kit.md), a
 * chart's row `is-open`.
 * Opening another one draws the detail only, so the mark is moved here, in place: drawing a
 * chart of hundreds of rows again for it would be too much, and without it the old row stayed
 * marked until the next drawing.
 */
export function markOpenRow() {
  const main = place.part('main');
  if (!main) return;
  for (const row of main.querySelectorAll('[data-id]')) {
    const open = state.detailId != null && sameId(row.dataset.id, state.detailId);
    if (row.classList.contains('kit-list-row')) {
      if ((row.getAttribute('aria-current') === 'true') !== open) {
        if (open) row.setAttribute('aria-current', 'true');
        else row.removeAttribute('aria-current');
      }
    } else if (row.classList.contains('is-open') !== open) row.classList.toggle('is-open', open);
  }
}

function drawMain(main) {
  // The add bar survives the repaint: what had been typed and where the cursor
  // was are noted down, and given back at the end. With that, repainting stops
  // being destructive here and there is no need to postpone it while typing
  // —which was exactly what kept the newly created task from showing, because
  // after sending it the focus stays in the field.
  const previous = main.querySelector('.add-task input');
  const kept = previous ? {
    text: previous.value,
    focus: document.activeElement === previous,
    cursor: previous.selectionStart,
  } : null;

  clear(main);
  paintViewHead(main);

  // The start waits for the server to say who is in (main.js startWaiting): nothing of anyone yet,
  // the search's results neither.
  if (state.waiting) {
    main.append(blank({ page: true, iconName: 'wifi-off', title: t('kit.offline.title'), text: t('kit.offline.server') }));
    return;
  }
  if (state.view.kind === 'search') {
    renderSearch(main);
    return;
  }
  // A view that can't be shown (store.js unavailableView): a project the server refused, or, without
  // a signal, one the device never kept. Said as it is, with nothing to add to: an empty project
  // with its add bar read as if everything in it had been lost.
  const why = unavailableView();
  if (why) {
    main.append(blank({
      page: true,
      iconName: why === 'refused' ? 'lock' : 'wifi-off',
      title: t(why === 'refused' ? 'project.unavailable.title' : 'offline.notKept.title'),
      text: t(why === 'refused' ? 'project.unavailable.text' : 'offline.notKept.text'),
    }));
    return;
  }
  if (state.loading && !state.groups.length && !state.tasks.length) {
    main.append(blank({ page: true, loading: true }));
    return;
  }
  if (state.view.kind === 'project') renderProject(main);
  else if (state.view.kind === 'overview') renderOverview(main);
  else renderNext(main);

  if (!kept) return;
  const fresh = main.querySelector('.add-task input');
  if (!fresh) return;
  if (kept.text) fresh.value = kept.text;
  if (kept.focus) {
    fresh.focus();
    const where = Math.min(kept.cursor ?? fresh.value.length, fresh.value.length);
    try { fresh.setSelectionRange(where, where); } catch { /* doesn't matter */ }
  }
}

/**
 * The project's «…», the one button of its head, in the order of every module: its settings, its
 * own trash, sharing, its public page (ticked while it is on), and apart, last and in red,
 * deleting it, its owner's alone (never in its settings' form: web-kit.md rule 13). Each by what
 * the person may do in it, as the server checks it.
 */
function headMenu(project) {
  return moreButton(() => projectMenuItems(project));
}

/**
 * A project's «…», its head's and its sidebar entry's (a right-click, a long press): each entry by
 * what the person may do in that project (its `my_role`), as the server checks it, and deleting it,
 * its owner's, last and in red: to the trash, back with Undo (rule 7).
 */
function projectMenuItems(project) {
  const role = project.my_role;
  const manages = ['owner', 'manager'].includes(role);
  const edits = manages || role === 'member';
  return [
    manages ? { label: t('project.edit'), iconName: 'edit', onClick: () => projectDialog(project) } : null,
    // Its trash, for whoever can bring things back from it (server/store.js, trash).
    edits ? { label: t('project.trash'), iconName: 'trash', onClick: () => trashDialog(project) } : null,
    // Who has it, for anyone in it, as in every module: whoever manages it shares it there; anyone
    // else sees who has it and leaves it from there (the kit's dialog, which the server answers
    // without `manage` for them), so leaving needs no entry of its own.
    project.my_role
      ? { label: t(manages ? 'kit.share.action' : 'kit.share.people'), iconName: 'users', onClick: () => membersDialog(project) }
      : null,
    // Its public page, only its owner's to turn on or off (server/public-page.js).
    project.is_mine
      ? { label: t('kit.public.action'), iconName: 'globe', current: Boolean(project.public_url), onClick: () => publicDialog(project) }
      : null,
    'separator',
    // Deleting it is its owner's alone (the server answers owner_only to anyone else).
    project.is_mine ? { label: t('project.delete'), iconName: 'trash', danger: true, onClick: () => trashProject(project) } : null,
  ];
}

/**
 * The view's head, the kit's (shell.head), the same in every app: the view's name, or the
 * project's with its icon and its «…»; ☰ in it where the sidebar isn't beside the view. Over the
 * view, not in it: the view scrolls under it.
 *
 * A project opened and not here yet, or one that can't be opened, is named from its sidebar entry,
 * with no «…»: the project drawn before stays in the state until the new one comes, and its name and
 * buttons stood for this one meanwhile (store.js shownProject).
 */
function paintViewHead(main) {
  const shell = frame();
  if (!shell) return;
  const onProject = state.view.kind === 'project';
  const project = onProject ? shownProject() : null;
  const named = project || (onProject ? projectById(state.view.id) : null);
  const title = onProject ? named?.name || t('app.title.project')
    : state.view.kind === 'overview' ? t('app.title.overview')
      : state.view.kind === 'search' ? searchTitle() : t('app.title.next');
  const head = shell.head({
    title,
    // Its emoji loose before its name, as every module's.
    icon: named?.icon || null,
    // «Next», the overview and the search have nothing of their own to act on: no «…».
    actions: project ? headMenu(project) : [],
    // The view's chips stay in sight while it scrolls, in the head.
    below: state.view.kind === 'next' ? nextFilterBar()
      : project && state.tasks.length && !state.unavailable ? viewBar(projectView()) : null,
  });
  // The window's tab in Cronum Work says what is open.
  if (title !== titled) {
    titled = title;
    place.retitle();
  }
  main.parentElement.querySelector(':scope > .kit-head')?.remove();
  main.before(head.element);
}

/** The view's name the window's tab was last told (place.retitle). */
let titled = null;

/** The view's name for Cronum Work's window (its tab): the project open, else the view's. */
export function viewTitle() {
  if (titled) return titled;
  return state.view.kind === 'project' ? projectById(state.view.id)?.name || t('app.title.project')
    : state.view.kind === 'overview' ? t('app.title.overview') : t('app.title.next');
}

/* --- «Next» view --- */

/** «Only mine», «Next»'s chip, in the view's head. */
function nextFilterBar() {
  return el('div', { class: 'filter-bar' },
    el('button', {
      class: 'kit-chip kit-chip--large',
      'aria-pressed': String(state.onlyMine),
      text: t('next.onlyMine'),
      onClick: toggleOnlyMine,
    }));
}

function renderNext(main) {

  if (!state.groups.length) {
    // No project yet: making one is offered right here, the kit's empty place with its button (rule
    // 11). On a phone the sidebar's foot, where projects are made, is behind ☰, and the view was the
    // only thing in sight. Not while the start waits for the server (as the foot, main.js showFrame).
    const first = !state.projects.length;
    main.append(blank({
      page: true,
      iconName: first ? 'folder' : 'check',
      title: first ? t('next.empty.noProjectsTitle') : t('next.empty.title'),
      text: first ? t('next.empty.noProjects') : t('next.empty.filtered'),
      action: first && !state.waiting ? { label: t('sidebar.newProject'), iconName: 'plus', onClick: () => projectDialog() } : null,
    }));
    return;
  }

  for (const group of state.groups) {
    main.append(el('h2', { class: `kit-group-title group--${group.key}` },
      el('span', { text: GROUP_KEYS[group.key] ? t(GROUP_KEYS[group.key]) : group.key }),
      el('span', { class: 'group__count', text: String(group.tasks.length) })));
    const list = el('ul', { class: 'tasks' });
    for (const task of group.tasks) list.append(taskRow(task, { withProject: true }));
    main.append(list);
  }
}

/* --- the search's results --- */

/**
 * What the sidebar's search found (store.js, search): the projects first, then
 * the tasks, each one opening where a notice does.
 */
function renderSearch(main) {
  const found = state.found;
  if (!found) {
    main.append(blank({ page: true, loading: true }));
    return;
  }
  // The kit's results screen, as in every module: each kind under
  // its heading with how many, the words found marked, the kit's blank when there is nothing.
  main.append(searchResults({
    query: found.text,
    sections: [
      { title: t('search.projects'), rows: found.projects.map((card) => foundRow('project', card, found.text)), list: el('ul', { class: 'tasks' }) },
      { title: t('search.tasks'), rows: found.tasks.map((card) => foundRow('task', card, found.text)), list: el('ul', { class: 'tasks' }) },
    ],
  }));
}

/**
 * A result, as Cronum Work's links show it (server/cards.js): its title, where
 * it is and when it is due, in its project's colour. Its address
 * (`?project=3&task=41`) says what it opens.
 */
function foundRow(kind, card, query = '') {
  const target = queryOf(card.url);
  const projectId = Number(target.get('project'));
  const taskId = Number(target.get('task')) || null;
  const project = state.projects.find((p) => p.id === projectId);
  const meta = [
    card.where ? el('span', {
      class: 'project-tag', style: { '--project-color': project?.color || 'var(--kit-muted)' },
    }, el('span', { text: card.where })) : null,
    card.due ? el('span', { class: 'task__dates', text: t('main.dates.until', { date: shortDate(card.due) }) }) : null,
  ].filter(Boolean);
  const open = () => openFound(projectId, taskId);
  const row = el('li', {
    ...itemRef(kind, card.id, card.title),
    class: `task${card.state === 'done' ? ' is-done' : ''}`,
    style: project?.color ? { '--state-color': project.color } : {},
    role: 'button',
    tabindex: '0',
    onClick: open,
    onKeydown: (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      open();
    },
  },
  kind === 'project' && project?.icon ? el('span', { class: 'found__icon', text: project.icon, 'aria-hidden': 'true' }) : null,
  el('span', { class: 'task__body' },
    el('span', { class: 'task__title' }, highlight(card.title, query)),
    meta.length ? el('span', { class: 'task__meta' }, meta) : null));
  // A result only points at where the task or the project is, with no check of its own: its card
  // doesn't say whether it is a phase or whose it is. A finger across it does nothing, and stays
  // the row's (rule 6 of the kit's web-kit.md).
  keepSwipe(row);
  return row;
}

/* --- a project's view --- */

function renderProject(main) {
  // Only the project on screen: another one's, left in the state while this one loads, would draw
  // its tasks and an add bar that writes into it.
  const project = shownProject();
  if (!project) {
    main.append(blank({ page: true, loading: true }));
    return;
  }

  // Its name, icon and buttons are in the view's head (paintViewHead); here, what it says of itself.
  const header = el('header', {
    class: 'project',
    style: { '--project-color': project.color || 'var(--kit-accent)' },
  },
  project.description ? el('p', { class: 'project__description', text: project.description }) : null,
    el('div', { class: 'project__metrics' },
      metric(t('project.metric.progress'), percent(project.progress),
        progressBar(project.progress, { color: project.color })),
      metric(t('kit.usage.items.tasks'),
        t('project.metric.tasksValue', { done: project.done_count, total: project.total })),
      project.overdue_count
        ? metric(t('project.metric.overdue'), String(project.overdue_count), null, 'is-alert') : null,
      project.at_risk_count
        ? metric(t('project.metric.atRisk'), String(project.at_risk_count), null, 'is-warning') : null,
      project.conflict_count
        ? metric(t('project.metric.conflicts'), String(project.conflict_count),
          canEdit() ? el('button', {
            class: 'kit-btn kit-btn--small',
            text: t('project.reschedule'),
            onClick: () => rescheduleDialog(project),
          }) : null, 'is-alert') : null,
      project.end_date ? metric(t('project.metric.target'), shortDate(project.end_date),
        project.slip > 0
          ? el('span', { class: 'metric__note is-alert', text: t('project.slip', { n: project.slip }) })
          : null) : null),
    // A finished project the owner's plan will delete: a week's notice, with the way to keep a copy.
    project.deletes_on ? el('p', { class: 'notice notice--conflict project__deleting' },
      t('project.deleting.notice', { date: shortDate(project.deletes_on) }), ' ',
      el('a', { href: at('/api/me/export'), download: '', text: t('project.deleting.export') })) : null,
    el('div', { class: 'team' }, project.members.map((m) => avatar(m, t('project.memberTitle', {
      name: m.display_name,
      role: ROLE_KEYS[m.role] ? t(ROLE_KEYS[m.role]) : m.role,
    })))));

  main.append(header);

  // Its views' chips are in the head (paintViewHead), in sight while it scrolls.
  const view = projectView();

  if (!state.tasks.length) {
    main.append(blank({ page: true, iconName: 'list-todo', title: t('project.empty.title'), text: t('project.empty.hint') }));
  } else if (view === 'board') {
    renderBoard(main, { card: (task) => taskRow(task, { onBoard: true }) });
  } else if (view === 'gantt') {
    renderGantt(main);
  } else if (view === 'dashboard') {
    renderDashboard(main);
  } else {
    const list = el('ul', { class: 'tasks tasks--tree' });
    for (const task of state.tasks) list.append(taskRow(task, { withIndent: true }));
    connectRowDrag(list);
    main.append(list);
  }

  // No tasks are added on the dashboard: it is for looking, not for touching.
  if (canEdit() && view !== 'dashboard') main.append(addBar(project));
}

function viewBar(view) {
  const change = (value) => {
    localStorage.setItem(VIEW_KEY, value);
    if (value === 'gantt') recenterOnToday();
    notify('main');
  };
  const bar = el('div', { class: 'view-bar' },
    el('div', { class: 'zoom', role: 'group', 'aria-label': t('project.views.label') },
      VIEWS.map(([key, label]) => el('button', {
        class: 'kit-chip kit-chip--large',
        'aria-pressed': String(view === key),
        text: t(label),
        onClick: () => change(key),
      }))));

  // The scale is set apart and labelled on purpose. It used to be three more
  // identical pills stuck to the view ones, so they read as a single row of
  // six buttons and nobody found the chart's zoom.
  if (view === 'gantt') {
    bar.append(el('div', { class: 'view-bar__scale' },
      el('span', { class: 'kit-hint', text: t('project.scale') }),
      zoomBar(() => notify('main'))));
  }
  return bar;
}

function metric(label, value, extra = null, cls = '') {
  return el('div', { class: `metric ${cls}` },
    el('span', { class: 'metric__label', text: label }),
    el('span', { class: 'metric__value', text: value }),
    extra);
}

/**
 * The add bar under the view: the kit's card, the same as Tasks' (addBar, rule 16 of its
 * web-kit.md), on a band of the page's colour that sticks to the view's foot over the Gantt.
 */
function addBar(project) {
  const bar = kitAddBar({
    placeholder: t('project.addTask.placeholder'),
    label: t('kit.add'),
    input: {
      'aria-label': t('project.addTask.label'),
      // This field is kept across repaints (see renderMain), so having the
      // focus here is no reason to postpone anything.
      'data-keep': 'yes',
    },
    onAdd: async (title, input) => {
      input.value = '';
      // If it could not be created, what was typed is given back: the store
      // already shows the notice, and this way it need not be typed again.
      if (!await createTask(project.id, { title })) {
        input.value = title;
        input.focus();
      }
    },
  });
  return el('div', { class: 'add-task' }, bar);
}

/* --------------------------------- one row -------------------------------- */

/**
 * To the trash with its whole breakdown, and back with Undo (store.js), from the detail's «…» or a
 * row's swipe: nothing to ask. Someone else's (or with parts of someone else's) is not theirs to
 * throw away: they are told whom to ask, as the server would answer (not_yours).
 */
function discardTask(task) {
  if (!mayDiscardTask(task)) {
    toast(t('errors.not_yours', { owner: ownerName(projectById(task.project_id) || state.project) }), { error: true });
    return;
  }
  deleteTask(task.id);
}

/**
 * A finger across a task's row, the same in every module (rule 6 of the kit's web-kit.md): to the
 * left to the trash, with Undo, when it is theirs to throw away; to the right done, or to do again,
 * as its round check, which a phase doesn't have (its parts finish it). The row slides itself, its
 * border and all, with the colour beside it.
 */
function swipeTask(row, task, tickable) {
  const done = task.status === 'done';
  rowSwipe(row, {
    content: row,
    left: mayEditTask(task) && mayDiscardTask(task) ? [trashAction(() => discardTask(task))] : [],
    right: tickable ? [{
      label: statusLabel(toggledStatus(task)), iconName: done ? 'restore' : 'check', tone: 'done',
      run: () => {
        if (!done) celebrate(row.querySelector('.kit-round-check') || row);
        toggleTaskDone(task.id);
      },
    }] : [],
  });
}

/** The states worth a word on a card of the board: its column already says the rest, and its tag says what it waits for. */
const CARD_ALARMS = ['overdue', 'at_risk'];

/**
 * A task's row: in the list, in «Next», and as a card of the board (`onBoard`, board.js), where it
 * wraps its title, says which phase it belongs to, and names its state only when it is an alarm.
 */
function taskRow(task, { withProject = false, withIndent = false, onBoard = false } = {}) {
  const done = task.status === 'done';
  const row = el('li', {
    'data-id': task.id,
    ...itemRef('task', task.id, task.title),
    // The kit's row: open in the detail, its soft background (rule 17 of its web-kit.md).
    class: `task kit-list-row state-${task.state}${done ? ' is-done' : ''}${onBoard ? ' task--card' : ''}`,
    'aria-current': state.detailId === task.id ? 'true' : null,
    style: withIndent ? { '--indent': `${task.depth * 20}px` } : {},
  });

  // By the role in the task's own project: a row of «Next» is ticked there as in its project.
  const tickable = !task.has_children && mayEditTask(task);
  const checkbox = el('button', {
    class: `kit-round-check${done ? ' kit-round-check--done' : ''}`,
    'aria-label': done ? t('main.task.markOpen') : t('main.task.markDone'),
    title: task.has_children ? t('main.task.doneByParts') : '',
    disabled: !tickable,
    onClick: (ev) => { ev.stopPropagation(); if (!done) celebrate(ev.currentTarget); toggleTaskDone(task.id); },
  });

  const title = el('span', { class: 'task__title', text: task.title });
  if (task.is_milestone) title.prepend(el('span', { class: 'task__milestone', text: '◆ ' }));

  const meta = el('span', { class: 'task__meta' });
  // On the board, cards of every phase share a column: its phase's name tells them apart.
  const phase = onBoard && task.parent_id != null ? state.tasks.find((x) => sameId(x.id, task.parent_id)) : null;
  if (phase) meta.append(el('span', { class: 'task__phase', text: phase.title }));
  if (withProject && task.project) {
    // The colour identifies the project: with several open at once, it is what
    // tells which one each task belongs to without reading the name.
    meta.append(el('span', {
      class: 'project-tag',
      style: { '--project-color': task.project.color || 'var(--kit-muted)' },
    },
    el('span', { text: task.project.icon }),
    el('span', { text: task.project.name })));
  }
  const dates = datesOf(task);
  if (dates) meta.append(el('span', { class: 'task__dates', text: dates }));
  if (task.priority !== 'none') {
    meta.append(el('span', {
      class: `priority priority--${task.priority}`,
      text: priorityLabel(task.priority),
    }));
  }
  // Photos or PDFs on it: a clip and how many, so they can be found without opening every task.
  if (task.files?.length) {
    meta.append(el('span', {
      class: 'task__files', title: t('kit.usage.counted.files', { n: task.files.length }),
      text: `📎 ${task.files.length}`,
    }));
  }
  if (task.blocked) {
    meta.append(el('span', {
      class: 'blocked-tag',
      text: t('main.task.waitsFor', {
        list: listFormat({ type: 'conjunction' }).format(task.blocked_by.map((b) => b.title)),
      }),
    }));
  }
  if (!done && task.state !== 'undated' && (!onBoard || CARD_ALARMS.includes(task.state))) {
    meta.append(el('span', { class: 'task__state', text: stateLabel(task.state) }));
  }

  append(row,
    checkbox,
    el('span', { class: 'task__body' }, title, meta),
    task.progress > 0 && !done ? progressBar(task.progress, { cls: 'progress--thin' }) : null,
    task.assignee ? avatar(task.assignee) : null);
  row.addEventListener('click', () => openDetail(task.id));
  swipeTask(row, task, tickable);
  return row;
}

/* --------------------------------- detail --------------------------------- */

/**
 * In Cronum Work, what the task in the detail is linked with in the other
 * modules (the kit's Linked row, suite-core links.js). One row for the panel,
 * kept across its redraws; on its own Projects never shows it.
 */
let linked = null;
let linkedRef = null;
function linkedRow(task) {
  linked ??= linksRow();
  const ref = `projects:task:${task.id}`;
  if (ref !== linkedRef) {
    linkedRef = ref;
    linked.show(ref, task.title);
  } else linked.setTitle(task.title);
  return linked.element;
}

/** A link changed elsewhere (the live channel's `links`): the row reads again if it is this task's. */
export function refreshLinks(events) {
  linked?.refresh(events);
}

/**
 * What the views keep between draws, let go: Projects unmounted from its window (main.js). The
 * next mount draws its own, from the top of its view.
 */
export function forgetViews() {
  linked?.destroy?.();
  linked = null;
  linkedRef = null;
  drawnView = null;
  dateFields.clear();
  drawnTask = null;
}

/**
 * A task's «…», the one menu of its detail's head (rule 5 of the kit's web-kit.md), for whoever
 * can change it: a task has nothing to share or publish of its own, so only, last and in red, to
 * the trash, at once and with Undo. Its words are the kit's order's last: anything of Projects'
 * own would go before it, apart.
 */
function detailMenu(task) {
  return moreButton(() => [
    { label: t('detail.deleteTask'), iconName: 'trash', danger: true, onClick: () => discardTask(task) },
  ]);
}

/**
 * How the last change made in the open task's detail went, by its head (the kit's saveState, as
 * Notes', rule 15): kept across the detail's redraws, which each change brings, and started again
 * for another task.
 */
const detailSave = { taskId: null, state: 'saved', show: null };
function paintSave(value) {
  detailSave.state = value;
  detailSave.show?.(value);
}
/** Without a signal: the browser's word, or the app's once a request found none (main.js). */
const offlineNow = () => state.offline || navigator.onLine === false;
/** A change of the detail on its way: «Guardando…», then saved, kept here without a signal, or failed. */
function tracked(job) {
  paintSave('saving');
  Promise.resolve(job).then((answer) => paintSave(answer == null ? 'error' : offlineNow() ? 'offline' : 'saved'),
    () => paintSave('error'));
  return job;
}

/** A person's name, from whom Projects knows (the workspace's people, the project's members). */
const personName = (id, project) => (id == null ? null
  : state.users.find((u) => sameId(u.id, id))?.display_name
    || (project?.members || []).find((m) => sameId(m.user_id, id))?.display_name || null);

/**
 * The detail's date fields on screen, each with what saves it (dateField). Looked at once more
 * before they go —the detail drawn again or closed, the app put in the background, Cronum Work
 * pausing or unmounting Projects (main.js)—, so a day picked is never left only on the screen.
 */
const dateFields = new Set();

/**
 * Saves what a date field of the detail shows and hasn't saved yet. On the iPhone a day picked can
 * reach the field without an event that says so (Tasks met it first):
 * saved only on `change`, the panel showed the day picked and the task opened again without it.
 */
export function flushDateFields() {
  for (const save of dateFields) save();
}

/**
 * A date field of the detail, with the rules of Tasks' own: `onPicked(day)` gets each new day once
 * it settles (null when it was emptied). On `input` and on `change` alike, after a pause: when the
 * iPhone writes the value (while picking, or only on accepting) changes from one browser to another,
 * and is nothing to build on. Once more after the field loses focus, which is when the iPhone may
 * write it, and before the field goes (flushDateFields). A day half typed or half rubbed out reads
 * as empty (`badInput`): it waits for the rest instead of taking the date away. What a save draws
 * waits while the field has the focus (main.js, inUse), so the picker doesn't close under the finger.
 */
function dateField(value, onPicked, { disabled = false } = {}) {
  let last = value || '';
  let timer = null;
  const input = el('input', { type: 'date', disabled });
  input.value = last;
  const save = () => {
    clearTimeout(timer);
    if (input.validity?.badInput || input.value === last) return;
    last = input.value;
    onPicked(input.value || null);
  };
  const picked = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 400);
  };
  input.addEventListener('input', picked);
  input.addEventListener('change', picked);
  input.addEventListener('blur', () => {
    setTimeout(save, 400);
    setTimeout(save, 1500);
  });
  if (!disabled) dateFields.add(save);
  return input;
}

/**
 * The detail of a task still on its way: its project loading, or the device's copy drawn while the
 * server is asked at the start. The kit's head all the same, so ← and × are there to leave it.
 */
function waitingDetail(layer) {
  // The project being opened, from the sidebar's: the one read last may still be another.
  const project = state.view.kind === 'project' ? projectById(state.view.id) : null;
  const head = frame()?.head({
    pane: 'detail', title: null,
    lead: el('span', { class: 'detail__breadcrumb', text: project?.name || '' }),
    actions: [],
  });
  if (head) layer.before(head.element);
  layer.append(blank({ loading: true }));
}

/** The task the detail drew last: what was typed to add a part to it goes back only to it. */
let drawnTask = null;
/** Whether the detail is being drawn: a save of its date fields on the way asks for it again. */
let drawingDetail = false;

export function renderDetail() {
  // The draw under way already shows what such a save changed (flushDateFields, below).
  if (drawingDetail) return;
  drawingDetail = true;
  try {
    drawDetail();
  } finally {
    drawingDetail = false;
  }
}

function drawDetail() {
  // The frame shows it or not (frame.js, showTaskScreen): a column from 960 px,
  // a screen of its own below.
  const layer = place.part('detail');
  // The fields about to go: what one of them shows and hasn't saved, now.
  flushDateFields();
  dateFields.clear();
  // The field that adds parts survives the redraw, as the view's add bar does (drawMain): what was
  // typed, the focus and the cursor are noted down and given back at the end. Postponing the redraw
  // while it had the focus (main.js, inUse) is what kept a new part from showing until the field
  // was left; on a phone, where the detail is the whole screen, nothing said it had been made.
  const adding = layer.querySelector('.breakdown__new');
  const kept = adding ? {
    task: drawnTask, text: adding.value, focus: document.activeElement === adding, cursor: adding.selectionStart,
  } : null;
  const task = openTask();
  // Gone —thrown away by someone else, or a notice's or a saved route's deleted since—: back to
  // the list (store.js says when that is sure).
  if (!task) closeGoneTask();
  clear(layer);
  layer.parentElement?.querySelector(':scope > .kit-head')?.remove();
  drawnTask = task?.id ?? null;
  if (!task) {
    if (state.detailId != null) waitingDetail(layer);
    return;
  }

  // By the role in the task's own project, as its row's check (mayEditTask): «Next» shows every
  // project at once and has none open, and the view's rule (canEdit) left its panel read only.
  const editable = mayEditTask(task);
  if (!sameId(detailSave.taskId, task.id)) {
    detailSave.taskId = task.id;
    detailSave.state = offlineNow() ? 'offline' : 'saved';
  }
  const saving = saveState(detailSave.state);
  detailSave.show = saving.set;
  const save = (changes) => tracked(updateTask(task.id, changes));
  const project = sameId(state.project?.id, task.project_id) ? state.project : projectById(task.project_id) || state.project;

  // With a border only on hover, on the phone it looked like fixed text and
  // nobody guessed that the title is edited there. Now it has a label and
  // looks like a field, like the rest.
  const title = el('textarea', {
    class: 'detail__title', rows: '2', 'aria-label': t('detail.titleLabel'),
    disabled: !editable,
  });
  title.value = task.title;
  title.addEventListener('change', () => {
    const value = title.value.trim();
    if (value && value !== task.title) save({ title: value });
    else title.value = task.title;
  });

  const select = (current, options, onChange) => {
    const s = el('select', { disabled: !editable, onChange: (ev) => onChange(ev.target.value, ev.target) });
    for (const [value, text] of options) {
      s.append(el('option', { value, text, selected: value === current }));
    }
    return s;
  };

  // Who can take it: the team of the task's own project, and whoever has it even if they left the
  // team since (who was assigned stays), so the field never says «Unassigned» of a task that is someone's.
  const team = (project?.members || []).map((m) => [String(m.user_id), m.display_name]);
  const holder = task.assignee?.display_name || task.assignee?.username;
  if (task.assignee_id != null && holder && !team.some(([id]) => id === String(task.assignee_id))) {
    team.push([String(task.assignee_id), holder]);
  }

  const body = el('div', { class: 'detail__body' });

  body.append(el('div', { class: 'detail__state' },
    el('span', { class: `kit-chip kit-chip--tint state-${task.state}`, style: { '--kit-chip': 'var(--state-text)' }, text: stateLabel(task.state) }),
    task.inherited_dates
      ? el('span', { class: 'detail__note', text: t('detail.inheritedDates') }) : null));

  if (task.blocked) {
    body.append(el('p', { class: 'notice notice--blocked' },
      t('detail.blocked', {
        n: task.blocked_by.length,
        list: listFormat({ type: 'conjunction' }).format(task.blocked_by.map((b) => b.title)),
      })));
  }

  for (const c of task.conflicts || []) {
    body.append(el('p', { class: 'notice notice--conflict' },
      t('detail.conflict', { n: c.days, title: c.predecessor_title })));
  }

  body.append(el('div', { class: 'detail__grid' },
    field(t('fields.status'), select(task.status,
      ['todo', 'doing', 'waiting', 'done'].map((s) => [s, statusLabel(s)]),
      (v, s) => { if (v === 'done') celebrate(s); save({ status: v }); })),
    field(t('detail.priority'), select(task.priority,
      ['none', 'low', 'medium', 'high', 'urgent'].map((p) => [p, priorityLabel(p) || t('task.priority.none')]),
      (v) => save({ priority: v }))),
    field(t('detail.assignee'), select(String(task.assignee_id ?? ''), [
      ['', t('detail.unassigned')],
      ...team,
    ], (v) => save({ assignee_id: v ? Number(v) : null }))),
  ));

  body.append(task.is_milestone && !task.has_children
    ? milestoneBlock(task, editable, save) : timeBlock(task, editable, save));

  if (!task.has_children) {
    const range = el('input', {
      type: 'range', min: '0', max: '100', step: '5', disabled: !editable,
    });
    range.value = String(task.progress);
    const label = el('span', { class: 'detail__pct', text: percent(task.progress) });
    range.addEventListener('input', () => { label.textContent = percent(range.value); });
    range.addEventListener('change', () => save({ progress: Number(range.value) }));
    body.append(el('div', { class: 'kit-field' },
      el('span', { class: 'kit-field__label' }, t('detail.progress'), ' ', label,
        task.expected != null
          ? el('span', { class: 'detail__note', text: ` · ${t('detail.expected', { pct: percent(task.expected) })}` })
          : null),
      range));
  }

  const notes = el('textarea', { class: 'detail__notes', rows: '4', disabled: !editable,
    placeholder: t('detail.notesPlaceholder') });
  notes.value = task.notes || '';
  notes.addEventListener('change', () => save({ notes: notes.value.trim() || null }));
  body.append(field(t('detail.notes'), notes));

  // Photos and PDFs (attachments.js). The new list is painted at once; the
  // live channel then brings the same to the other tabs.
  append(body, filesBlock(task, editable, {
    onChange: (files) => {
      task.files = files;
      notify('main', 'detail');
    },
    // A file dropped on the detail or pasted into it is added too, as in Tasks.
    dropTarget: layer,
  }));

  /* breakdown: only in its project's view, which has its parts (childrenOf reads the open project's
     tasks); a milestone is a moment, with no parts to add (the switch is for a task without them) */
  const children = childrenOf(task.id);
  const addable = editable && task.depth < 2 && !task.is_milestone;
  if (state.view.kind === 'project' && (children.length || addable)) {
    const block = el('div', { class: 'detail__block' },
      el('h3', { text: t('detail.breakdown') }));
    const list = el('ul', { class: 'breakdown' });
    for (const child of children) {
      list.append(el('li', { class: child.status === 'done' ? 'is-done' : '' },
        el('button', {
          class: `kit-round-check${child.status === 'done' ? ' kit-round-check--done' : ''}`,
          disabled: child.has_children || !editable,
          onClick: (ev) => { if (child.status !== 'done') celebrate(ev.currentTarget); toggleTaskDone(child.id); },
        }),
        el('button', {
          class: 'breakdown__title', text: child.title,
          onClick: () => openDetail(child.id),
        }),
        child.end_date ? el('span', { class: 'task__dates', text: shortDate(child.end_date) }) : null));
    }
    block.append(list);
    if (addable) {
      const fresh = el('input', {
        type: 'text', placeholder: t('detail.addPart'), class: 'breakdown__new',
        // Kept across redraws (above), so having the focus here is no reason to postpone one.
        'data-keep': 'yes',
      });
      fresh.addEventListener('keydown', async (ev) => {
        if (ev.key !== 'Enter' || !fresh.value.trim()) return;
        const title = fresh.value.trim();
        fresh.value = '';
        // Refused, what was typed is given back, to the field there is by then (a redraw may have
        // put a new one in this one's place), as the add bar does: the store already said why.
        if (!await createTask(task.project_id, { title, parent_id: task.id })) {
          const now = (sameId(drawnTask, task.id) && place.part('detail').querySelector('.breakdown__new')) || fresh;
          now.value = title;
          now.focus();
        }
      });
      block.append(fresh);
    }
    body.append(block);
  }

  if (state.view.kind === 'project' && editable) {
    body.append(placementBlock(task));
  }

  if (state.view.kind === 'project' && !task.has_children) {
    body.append(dependenciesBlock(task, editable));
  }

  // «Do it with Croc», at the foot (croc.js): only in Cronum Work, only for whoever uses Croc,
  // and only on a task that is one to finish. On its own Projects never shows it.
  append(body, crocRow(task)?.element);

  // The kit's head over a detail, the same in every module: ← on a phone (× beside the view is the
  // kit's, and Escape closes it too), the project it belongs to and, for whoever can change it, how
  // its last change went (rule 15), and its «…».
  const head = frame()?.head({
    pane: 'detail', title: null,
    lead: [el('span', { class: 'detail__breadcrumb', text: task.project?.name || state.project?.name || '' }),
      editable ? saving.node : null],
    actions: mayEditTask(task) ? detailMenu(task) : [],
  });
  if (head) layer.before(head.element);
  // Who made it and who changed it last, in the words of every module (kit.stamps, as Tasks'):
  // whoever isn't the project's owner may throw away only their own, and this says whose it is.
  const lines = stamps({
    author: personName(task.created_by, project), created: task.created_at,
    editor: personName(task.updated_by, project), updated: task.updated_at,
    completed: task.status === 'done' ? task.completed_at : null,
  });
  layer.append(
    field(t('detail.title'), title),
    // What it is linked with in the other modules of Cronum Work, under its title.
    linkedRow(task),
    body,
    el('p', { class: 'detail__footer', text: footerText(task) }),
    el('div', { class: 'kit-stamps detail__stamps' }, lines.map((text) => el('span', { text }))),
  );

  // What the field to add parts had, given back now that its new one is on the page.
  const fresh = layer.querySelector('.breakdown__new');
  if (!fresh || !kept || !sameId(kept.task, task.id)) return;
  if (kept.text) fresh.value = kept.text;
  if (kept.focus) {
    fresh.focus();
    const where = Math.min(kept.cursor ?? fresh.value.length, fresh.value.length);
    try { fresh.setSelectionRange(where, where); } catch { /* doesn't matter */ }
  }
}

/* ---------------------------------- when ---------------------------------- */

/** Which pair of dates rules (server values) and how each one is called. */
const PINS = [
  ['dates', 'detail.anchor.dates'],
  ['start_duration', 'detail.anchor.start_duration'],
  ['end_duration', 'detail.anchor.end_duration'],
  ['duration', 'detail.anchor.duration'],
];

const IN_DAYS = { days: 1, weeks: 7, months: 30 };

/** The visible name of each duration unit (the select's values are internal). */
const UNIT_KEYS = {
  days: 'detail.unit.days',
  weeks: 'detail.unit.weeks',
  months: 'detail.unit.months',
};

/** The unit in which a duration given in days reads most naturally. */
function unitOf(days) {
  if (days && days % 30 === 0) return 'months';
  if (days && days % 7 === 0) return 'weeks';
  return 'days';
}

/**
 * The three time parameters, with the spare one greyed out.
 *
 * You choose which pair rules and the third one is computed. The computed one
 * is shown anyway, but disabled: hiding it would force doing the sum in your
 * head to know when something ends, which is exactly what we want to avoid.
 */
function timeBlock(task, editable, save) {
  const inherited = task.inherited_dates;
  const anchor = PINS.some(([v]) => v === task.anchor) ? task.anchor : 'dates';
  const can = editable && !inherited;

  const days = task.duration || task.duration_days || null;
  const unit = unitOf(task.duration_days);

  const anchorSelect = el('select', {
    disabled: !can,
    onChange: (ev) => save({ anchor: ev.target.value, duration_days: days || 1 }),
  }, PINS.map(([v, key]) => el('option', { value: v, text: t(key), selected: v === anchor })));

  // Each date only while it is one of the pair that rules (the other is worked out from them).
  const dateOf = (value, active, onPicked) => dateField(value, onPicked, { disabled: !can || !active });

  const number = el('input', {
    type: 'number', min: '1', step: '1',
    disabled: !can || anchor === 'dates',
    class: 'kit-input time__number',
  });
  number.value = days ? String(Math.round((days / IN_DAYS[unit]) * 100) / 100) : '';

  const unitSelect = el('select', { class: 'kit-input', disabled: !can || anchor === 'dates' },
    Object.keys(IN_DAYS).map((u) => el('option', {
      value: u, text: t(UNIT_KEYS[u]), selected: u === unit,
    })));

  const saveDuration = () => {
    const n = Number(number.value);
    if (!(n > 0)) return;
    save({ duration_days: Math.round(n * IN_DAYS[unitSelect.value]), anchor });
  };
  number.addEventListener('change', saveDuration);
  unitSelect.addEventListener('change', saveDuration);

  const block = el('div', { class: 'detail__block' },
    el('h3', { text: t('detail.when') }),
    // A phase can't be a milestone (its days are its parts'): one made so elsewhere can be undone.
    !task.has_children || task.is_milestone ? milestoneSwitch(task, editable, save) : null,
    field(t('detail.anchor.label'), anchorSelect),
    el('div', { class: 'detail__grid' },
      field(t('fields.starts_at'), dateOf(task.start_date,
        anchor === 'dates' || anchor === 'start_duration',
        (v) => save({ start_date: v, anchor }))),
      field(t('fields.ends_at'), dateOf(task.end_date,
        anchor === 'dates' || anchor === 'end_duration',
        (v) => save({ end_date: v, anchor })))),
    el('div', { class: 'time__duration' },
      el('span', { class: 'kit-hint', text: t('detail.duration') }), number, unitSelect,
      days ? el('span', { class: 'kit-hint', text: t('detail.durationDays', { n: days }) }) : null));

  if (inherited) {
    block.append(el('p', { class: 'kit-hint',
      text: t('detail.inheritedNote') }));
  } else if (task.pinned_to_today) {
    block.append(el('p', { class: 'notice notice--floating' }, t('detail.floating')));
  } else if (task.auto_scheduled) {
    block.append(el('p', { class: 'kit-hint',
      text: t('detail.autoScheduled') }));
  }
  return block;
}

/**
 * «Milestone»: a moment of the plan rather than work that lasts —a delivery, a review, an
 * opening—, one day, a diamond in the Gantt and one of the dashboard's milestones. Only an
 * assistant could make one: the app read the flag and never
 * wrote it. What it does to the dates is milestoneChange's (offline-model.js), the same with or
 * without a signal; a phase's dates are its parts', so it only takes the flag off one.
 */
function milestoneSwitch(task, editable, save) {
  const row = switchRow(t('detail.milestone'), {
    checked: task.is_milestone,
    hint: t('detail.milestoneHint'),
    onChange: (on) => save(task.has_children ? { is_milestone: on } : milestoneChange(task, on)),
  });
  row.classList.add('detail__milestone');
  if (!editable) row.querySelector('.kit-switch')?.setAttribute('disabled', '');
  return row;
}

/** When a milestone is: the switch that made it one, and its one day. */
function milestoneBlock(task, editable, save) {
  return el('div', { class: 'detail__block' },
    el('h3', { text: t('detail.when') }),
    milestoneSwitch(task, editable, save),
    el('div', { class: 'detail__grid' },
      // Its day is both its dates: with only its start sent, a milestone kept the end it was given
      // and could be neither moved past it (the server answered «the end is before the start») nor
      // left without a date (that end was still its day).
      field(t('fields.date'), dateField(task.start_date,
        (day) => save({ start_date: day, end_date: day, anchor: 'dates' }), { disabled: !editable }))));
}

/* -------------------------------- placement ------------------------------- */

/**
 * Where the task goes: inside which phase, and in what order among its siblings.
 *
 * The dropdown only offers valid targets —not itself, nor anything hanging
 * from it, nor anything that would push the breakdown below three levels—
 * instead of letting you pick and having the server answer no. The server
 * validates it anyway; this is so as not to waste anyone's time. The tree's
 * arithmetic is the drag's (tree-model.js), the same for both ways of moving.
 */
function placementBlock(task) {
  const forbidden = descendantsOf(state.tasks, task.id);
  const below = depthBelow(state.tasks, task.id);

  const targets = [['', t('detail.placement.topLevel')]];
  for (const x of state.tasks) {
    if (x.id === task.id || forbidden.has(x.id)) continue;
    if (x.depth + 1 + below > 2) continue;   // three levels at most
    targets.push([String(x.id), `${'· '.repeat(x.depth)}${x.title}`]);
  }

  const where = el('select', {
    onChange: (ev) => changePhase(task.id, ev.target.value ? asId(ev.target.value) : null),
  }, targets.map(([v, text]) => el('option', {
    value: v, text, selected: v === String(task.parent_id ?? ''),
  })));

  const siblings = siblingsOf(task);
  const position = siblings.findIndex((x) => x.id === task.id);

  const arrow = (direction, label) => el('button', {
    class: 'kit-btn kit-btn--small',
    text: label,
    title: direction < 0 ? t('detail.placement.upTitle') : t('detail.placement.downTitle'),
    disabled: direction < 0 ? position <= 0 : position >= siblings.length - 1,
    onClick: () => moveTaskBy(task.id, direction),
  });

  return el('div', { class: 'detail__block' },
    el('h3', { text: t('detail.placement.title') }),
    field(t('detail.placement.parent'), where),
    el('p', { class: 'kit-hint',
      text: t('detail.placement.hint') }),
    siblings.length > 1
      ? el('div', { class: 'placement__order' },
        el('span', { class: 'kit-hint',
          text: t('detail.placement.position', { pos: position + 1, total: siblings.length }) }),
        arrow(-1, t('detail.placement.up')),
        arrow(1, t('detail.placement.down')))
      : null);
}

/* ------------------------------ dependencies ------------------------------ */

/** The four kinds of link, in the order the dropdown offers them. */
const DEPENDENCY_TYPES = ['FS', 'SS', 'FF', 'SF'];

/**
 * A task's dependencies, in both directions.
 *
 * They only appear on tasks without a breakdown: linking a phase is ambiguous,
 * because its dates are not its own but the envelope of its parts. The server
 * rejects it anyway; here it is not even offered.
 */
function dependenciesBlock(task, editable) {
  const block = el('div', { class: 'detail__block' },
    el('h3', { text: t('detail.deps.title') }));

  const candidates = state.tasks.filter((x) => !x.has_children && x.id !== task.id);

  const section = (heading, asWhat, emptyText) => {
    // asWhat: 'successor' → this task goes after; 'predecessor' → it goes before
    const mine = state.dependencies.filter((d) => (asWhat === 'successor'
      ? d.successor_id === task.id : d.predecessor_id === task.id));
    const otherOf = (d) => (asWhat === 'successor' ? d.predecessor_id : d.successor_id);
    const linked = new Set(mine.map(otherOf));

    const list = el('ul', { class: 'breakdown' });
    for (const dep of mine) {
      const other = state.tasks.find((x) => x.id === otherOf(dep));
      const lag = lagText(dep.lag_days);
      list.append(el('li', {},
        el('button', {
          class: 'breakdown__title',
          text: other?.title || t('detail.deps.deleted'),
          onClick: () => other && openDetail(other.id),
        }),
        el('span', {
          class: 'task__dates',
          text: dependencyLabel(dep.type) + (lag ? ` · ${lag}` : ''),
        }),
        editable ? el('button', {
          class: 'kit-icon-btn kit-icon-btn--small', title: t('detail.deps.remove'), 'aria-label': t('detail.deps.remove'),
          onClick: () => deleteDependency(dep.id),
        }, icon('x')) : null));
    }
    if (!mine.length) list.append(el('li', { class: 'kit-hint', text: emptyText }));

    const sub = el('div', { class: 'dependencies__section' },
      el('h4', { class: 'kit-eyebrow', text: heading }), list);

    const free = candidates.filter((x) => !linked.has(x.id));
    if (editable && free.length) {
      const which = el('select', { class: 'kit-input' }, free.map((x) =>
        el('option', { value: String(x.id), text: x.title })));
      const type = el('select', { class: 'kit-input' }, DEPENDENCY_TYPES.map((v) =>
        el('option', { value: v, text: dependencyLabel(v) })));
      const lagInput = el('input', { type: 'number', value: '0', step: '1',
        'aria-label': t('detail.deps.lagLabel'), class: 'kit-input dependencies__lag' });

      // One sentence around the input ("Wait [2] days"): each language puts the
      // number where it goes, so the text is cut at its {days}.
      const [waitBefore = '', waitAfter = ''] = t('detail.deps.wait').split('{days}');

      // Each dropdown on its own line: task titles and the names of the
      // dependency kinds don't fit side by side in a 380 px panel, and squeezing
      // them is what left the selects reduced to an arrow.
      sub.append(el('div', { class: 'dependencies__add' },
        which,
        type,
        el('div', { class: 'dependencies__wait' },
          waitBefore.trim() ? el('span', { class: 'kit-hint', text: waitBefore.trim() }) : null,
          lagInput,
          waitAfter.trim() ? el('span', { class: 'kit-hint', text: waitAfter.trim() }) : null),
        el('button', {
          class: 'kit-btn',
          text: t('detail.deps.link'),
          onClick: () => createDependency({
            predecessor_id: asWhat === 'successor' ? asId(which.value) : task.id,
            successor_id: asWhat === 'successor' ? task.id : asId(which.value),
            type: type.value,
            lag_days: Number(lagInput.value) || 0,
          }),
        })));
    }
    return sub;
  };

  block.append(
    section(t('detail.deps.after'), 'successor', t('detail.deps.noneAfter')),
    section(t('detail.deps.before'), 'predecessor', t('detail.deps.noneBefore')),
  );
  return block;
}

function footerText(task) {
  const parts = [];
  if (task.duration) parts.push(t('detail.footer.duration', { n: task.duration }));
  if (task.end_date && task.status !== 'done') {
    const days = Math.round((new Date(`${task.end_date}T00:00:00Z`)
      - new Date(`${today()}T00:00:00Z`)) / 86400000);
    if (days < 0) parts.push(t('detail.footer.overdue', { n: Math.abs(days) }));
    else if (days === 0) parts.push(t('detail.footer.dueToday'));
    else parts.push(t('detail.footer.left', { n: days }));
  }
  // Slack is only mentioned when it means something: on a loose task with no
  // dependencies and no project end date it tells nothing.
  if (task.status !== 'done' && task.slack != null) {
    if (task.critical) parts.push(t('detail.footer.critical'));
    else parts.push(t('detail.footer.slack', { n: task.slack }));
  }
  return parts.join(' · ');
}
