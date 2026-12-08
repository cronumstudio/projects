/**
 * The app's state and the actions against the API.
 *
 * The changes Projects can make without a signal (projects and tasks: creating, editing, moving,
 * linking, deleting) go through the queue (sync.js): with a signal they leave at once and the
 * server's answer is drawn as always; without one they wait on the device, and what they change is
 * drawn here (offline-model.js) and kept in the device's copy, so it is still there after closing
 * the app. The team, rescheduling and the public page need the server and are not queued.
 */
import { API, Offline, ApiError } from './api.js';
import { keepWorkspace, keepView, readView, swapKeptId } from './copy.js';
import {
  write, tempId, isOffline, sawNoSignal, sawSignal, checkSignal, flush, syncReady, pendingCount,
} from './sync.js';
import * as model from './offline-model.js';
import { toast, undoToast } from './util.js';
import { t } from '../suite/i18n.js';

const { sameId, asId } = model;

export const state = {
  user: null,
  users: [],
  projects: [],
  // The archived ones, which the workspace leaves out: the fold at the sidebar's foot (loadArchived).
  archived: [],
  // Places in others' projects offered to this person and not answered yet.
  offers: [],

  // What is being looked at: { kind: 'next' } | { kind: 'project', id } | { kind: 'overview' }
  // | { kind: 'search' } (the sidebar's search, its results)
  view: { kind: 'next' },
  onlyMine: false,

  // The sidebar's search: what is typed in it, the view it was started from
  // ({ view, detailId }), and what it found ({ text, projects, tasks }).
  searchText: '',
  searchFrom: null,
  found: null,

  // Content of the current view
  groups: [],          // "Next"
  project: null,       // the open project, already serialised
  tasks: [],
  dependencies: [],
  overview: null,      // every project with its tasks, for the overview

  detailId: null,
  loading: false,
  // A view that can't be shown, and why: { kind, id, why } with `why` 'refused' (the server said
  // the project isn't there for this person: deleted, or their place in it gone) or 'notKept'
  // (without a signal, and the device never kept it). See unavailableView.
  unavailable: null,
  // What is shown is the last thing downloaded, not what there is right now.
  offline: false,
  // The start waits for the server to say who is in, with nothing of anyone to draw (main.js
  // startWaiting): the frame is empty, with nothing to open nor make there.
  waiting: false,
  // Changes made without a signal still waiting to be sent (sync.js).
  pending: 0,
  // Of those, the ones a server in trouble didn't take while there is a signal (sync.js unsentCount).
  unsent: 0,
};

/**
 * What this installation is (/api/auth/config: the largest file, whether it is Cronum Work), for
 * Settings and a file attached: asked the first time one needs it, not on every start. →
 * state.authConfig, undefined while the server doesn't answer.
 */
let configAsking = null;
export function needConfig() {
  if (state.authConfig) return Promise.resolve(state.authConfig);
  configAsking ??= API.config().then((config) => { state.authConfig = config; }, () => {}).finally(() => { configAsking = null; });
  return configAsking.then(() => state.authConfig);
}

/* ---------------------------- the device's copy --------------------------- */

/**
 * Fills the state from what this device kept (copy.js), to draw at once while
 * the server is asked: the workspace, and the view the start opens when the
 * device has it. → whether that view's content was there; without it the view
 * shows itself loading, as on any start.
 */
export function restoreCopy(copy, view) {
  // What the copy draws is not the server's word on the view (openTaskGone).
  answeredView = null;
  Object.assign(state, {
    user: copy.user,
    users: copy.users,
    projects: copy.projects,
    view,
    groups: [], project: null, tasks: [], dependencies: [],
    offline: false,
  });
  let drawn = false;
  if (view.kind === 'project' && sameId(copy.project?.id, view.id)) {
    state.project = copy.project.project;
    state.tasks = copy.project.tasks || [];
    state.dependencies = copy.project.dependencies || [];
    drawn = Boolean(state.project);
  } else if (view.kind === 'next' && copy.next) {
    state.groups = copy.next.groups || [];
    drawn = true;
  }
  state.loading = !drawn;
  return drawn;
}

/* -------------------------------- pub / sub ------------------------------- */

const subscribers = new Set();
export const subscribe = (fn) => { subscribers.add(fn); return () => subscribers.delete(fn); };

/** Says which zones must be repainted: 'sidebar', 'main', 'detail'. */
export function notify(...zones) {
  const dirty = new Set(zones.length ? zones : ['sidebar', 'main', 'detail']);
  subscribers.forEach((fn) => fn(dirty));
}

/* ------------------------------ our own echoes ----------------------------- */

/**
 * The live channel tells every tab of a project that it changed, this one too: each change this
 * tab sends comes back as a notice (`change` of its project) a moment later. This tab already
 * read the project anew after its change —or got it in the answer—, so reloading again on that
 * echo only drew the whole chart a second time and asked the server for all of it once more.
 *
 * So a change sent from here expects its echo, and the first notice of that project that comes
 * back is let go (ownEcho, which main.js asks). It is a count, not a filter: the notice doesn't
 * say which tab sent it, so whichever of that project's notices comes first is taken as the echo.
 * That is safe because what this tab reads after its change is newer than every notice up to its
 * own: one from someone else that arrived first is already in it, and one that comes after ours
 * finds nothing expected and reloads. The server publishes before it answers, so the echo is
 * expected from the moment the request leaves; a refused change publishes nothing and expects
 * nothing; and an echo that never came stops being expected shortly after the answer.
 */
const echoes = [];
/** How long after the answer an echo is still waited for: the channel groups notices 300 ms. */
const ECHO_AFTER_ANSWER_MS = 3000;
/** And at most, however long the answer takes. */
const ECHO_AT_MOST_MS = 60000;

function expectEcho(projectId) {
  if (projectId == null) return { settle() {}, cancel() {} };
  const echo = { projectId: Number(projectId), until: Date.now() + ECHO_AT_MOST_MS };
  echoes.push(echo);
  return {
    settle() { echo.until = Math.min(echo.until, Date.now() + ECHO_AFTER_ANSWER_MS); },
    cancel() { const at = echoes.indexOf(echo); if (at >= 0) echoes.splice(at, 1); },
  };
}

/**
 * Whether a live notice is the echo of a change this tab made (expectEcho): then it is let go,
 * and nothing is reloaded for it. A notice says who made the change when the server knows it;
 * one someone else made is never taken for ours.
 */
export function ownEcho(event) {
  const data = event?.data;
  if (event?.event !== 'change' || data?.type !== 'change' || data.project_id == null) return false;
  if (data.by != null && data.by !== state.user?.id) return false;
  const now = Date.now();
  for (let i = echoes.length - 1; i >= 0; i--) if (echoes[i].until < now) echoes.splice(i, 1);
  const at = echoes.findIndex((echo) => echo.projectId === Number(data.project_id));
  if (at < 0) return false;
  echoes.splice(at, 1);
  return true;
}

/**
 * Whether a live notice concerns what is on screen: with a project open, only one of that project
 * (or one that names none) reads it again; Next, the overview and the search show every project.
 */
export function touchesView(event, view = state.view) {
  if (view?.kind !== 'project') return true;
  const projectId = event?.data?.project_id;
  return projectId == null || Number(projectId) === Number(view.id);
}

/**
 * What a batch of live notices asks to read again (main.js): the view on screen, when one of them
 * concerns it (touchesView) and isn't the echo of a change made here (ownEcho); the workspace, when a
 * place in a project was offered, accepted, declined or taken away; and the Linked rows of the links
 * that changed (Cronum Work). Every echo is asked, even when nothing is read now (the window put
 * away): one left unasked would still be waited for, and the next notice of its project let go.
 */
export function readsFor(events) {
  const news = events.filter((e) => e.event !== 'links' && !ownEcho(e));
  return {
    view: news.some((e) => touchesView(e)),
    workspace: events.some((e) => ['offer', 'member', 'project'].includes(e.data?.type)),
    links: events.filter((e) => e.event === 'links'),
  };
}

/**
 * Sends a change of `projectId` (through the queue, sync.js) that will come back as a notice: its
 * echo is expected from now, and no longer if the server refused it (it published nothing then)
 * or it waits for the signal. → `{ answer }` or `{ queued: true }`.
 */
async function sending(projectId, change) {
  const echo = expectEcho(projectId);
  try {
    const sent = await write(change);
    if (sent.queued) echo.cancel();
    else echo.settle();
    return sent;
  } catch (err) {
    echo.cancel();
    throw err;
  }
}

/* ------------------------- changes without a signal ------------------------ */

/**
 * A change that waits for the signal, drawn and kept: in the open project when it is that one,
 * else in the device's copy of it (a task ticked from «Next»), so opening it shows it too.
 */
async function keepChange(projectId, change) {
  const view = { kind: 'project', id: projectId };
  if (state.view.kind === 'project' && sameId(state.view.id, projectId) && state.project) {
    const data = change({ project: state.project, tasks: state.tasks, dependencies: state.dependencies });
    Object.assign(state, { project: data.project, tasks: data.tasks, dependencies: data.dependencies });
    notify('main', 'detail');
    await keepView(view, data);
  } else {
    const kept = await readView(view);
    if (kept) await keepView(view, change(kept));
  }
  if (state.view.kind === 'next') await keepView({ kind: 'next' }, { groups: state.groups });
}

/** The sidebar's projects as they are now, kept: offline that is what the next start draws. */
function keepProjects() {
  return keepWorkspace({ user: state.user, users: state.users, projects: state.projects });
}

/**
 * A view as the server just gave it, kept for the next start; not while changes made here still
 * wait to be sent: the device's copy has them drawn (keepChange), the server's version doesn't yet,
 * and kept over it, they were gone from what an offline start shows until the queue went. The
 * server's version is kept once they have gone (changesSent reads it again), as fresh.js does.
 */
function keepRead(view, data) {
  if (!pendingCount()) keepView(view, data);
}

/**
 * Something made without a signal got its real id from the server (sync.js onCreated): the same
 * thing, under that id, everywhere it shows and in the device's copy. What was done to it
 * meanwhile, still queued, the kit has already pointed at it.
 */
export async function adoptId({ tempId: from, id }) {
  const to = asId(String(id));
  for (const key of ['projects', 'tasks', 'dependencies', 'groups', 'project', 'overview', 'view', 'searchFrom']) {
    state[key] = model.swapId(state[key], from, to);
  }
  if (state.detailId === from) state.detailId = to;
  await swapKeptId(from, to, model.swapId);
  notify();
}

/** A change made without a signal the server refused when it went (sync.js onDropped). */
export function changeDropped({ error }) {
  toast(t('kit.offline.dropped', { reason: error?.message || t('errors.generic') }), { error: true, duration: 8000 });
  refresh({ quiet: true }).catch(() => {});
}

/** What was made without a signal has gone: the server's version is drawn over the device's. */
export function changesSent({ sent, left }) {
  if (!left) toast(t('kit.offline.sent', { n: sent }));
  refresh({ quiet: true }).catch(() => {});
  loadArchived();
}

/* --------------------------------- queries -------------------------------- */

/** A project this person sees: in use, or archived, which isn't in the workspace but opens all the same. */
export const projectById = (id) => state.projects.find((p) => sameId(p.id, id))
  || state.archived.find((p) => sameId(p.id, id)) || null;
export const taskById = (id) => state.tasks.find((task) => sameId(task.id, id))
  || state.groups.flatMap((g) => g.tasks).find((task) => sameId(task.id, id))
  || null;
export const openTask = () => (state.detailId ? taskById(state.detailId) : null);

/**
 * The view whose content the server gave last (`kind:id`), as opposed to the device's copy drawn at
 * the start while the server is asked (restoreCopy): only an answer of the server, or no signal to
 * get one, says that a task is gone from it (openTaskGone).
 */
let answeredView = null;
const viewKey = (view) => `${view?.kind}:${view?.id ?? ''}`;

/**
 * Whether the task open in the detail is gone for good from what is on screen: a teammate or an
 * assistant threw it away, «Next» let it go (done, or given to someone else with «Only mine»), or a
 * notice or a saved route (`?project=3&task=41`) names one deleted since. Not while the view loads,
 * nor before the server has answered for it: at the start the device's copy is drawn first, and a
 * task someone made since isn't in it yet. Nor a task made here without a signal whose creation is
 * on its way: its provisional id becomes the real one in a moment (adoptId).
 */
export function openTaskGone() {
  if (state.detailId == null || openTask() || state.loading) return false;
  if (model.isTempId(state.detailId) && state.pending > 0) return false;
  return state.offline || answeredView === viewKey(state.view);
}

/**
 * The detail closed when its task is gone (openTaskGone): back to the list, instead of an empty
 * panel without ← or × to leave it. → whether it closed.
 */
export function closeGoneTask() {
  if (!openTaskGone()) return false;
  state.detailId = null;
  return true;
}

export const currentProject = () =>
  (state.view.kind === 'project' ? projectById(state.view.id) : null);

/**
 * The open project, only while it is the one on screen. Opening another, the one before could stay
 * in the state until the new one's answer came, or for good if it was refused: its name, its
 * buttons and its add bar stood for the new one meanwhile, and the bar wrote into the old one.
 */
export const shownProject = () =>
  (state.view.kind === 'project' && sameId(state.project?.id, state.view.id) ? state.project : null);

/**
 * Why the view on screen can't be shown ('refused', 'notKept'), or null when it can: a record of
 * another view, left from before, says nothing of this one.
 */
export function unavailableView() {
  const gone = state.unavailable;
  return gone && gone.kind === state.view.kind && String(gone.id ?? '') === String(state.view.id ?? '') ? gone.why : null;
}

/** Whether the current view can be written to. */
export function canEdit() {
  const p = shownProject() || currentProject();
  if (!p) return false;
  return ['owner', 'manager', 'member'].includes(p.my_role);
}

/**
 * Whether this person can act on this task (tick it, throw it away): by their role in the task's
 * own project, wherever its row is. «Next» shows every project at once and has no open one, so
 * the view's rule (canEdit) left its rows with nothing to do.
 */
export function mayEditTask(task) {
  const p = projectById(task?.project_id);
  return p ? ['owner', 'manager', 'member'].includes(p.my_role) : canEdit();
}

export const canManage = () => {
  const p = shownProject() || currentProject();
  return p ? ['owner', 'manager'].includes(p.my_role) : false;
};

/** The name of a project's owner, from its team (the owner is in it, with the role «owner»). */
export const ownerName = (project) => (project?.members || []).find((m) => m.user_id === project.owner_id)?.display_name || '';

/**
 * Whether this person may throw this task away (the server's rule, store.js notYours): its
 * project's owner anything; anyone else who edits, only a task that is all theirs —it and every
 * part of it made by them. A task made here offline is theirs.
 */
export function mayDiscardTask(task) {
  const project = projectById(task.project_id) || state.project;
  if (!project || project.is_mine) return true;
  const me = state.user?.id;
  const family = [task];
  for (let i = 0; i < family.length; i += 1) family.push(...childrenOf(family[i].id));
  return family.every((t) => (t.created_by ?? me) === me);
}

/** A task's direct children, in order. */
export const childrenOf = (id) => state.tasks.filter((task) => task.parent_id === id);

/* ---------------------------------- load ---------------------------------- */

export async function loadWorkspace() {
  let data;
  try {
    data = await API.bootstrap();
  } catch (err) {
    if (err instanceof Offline) sawNoSignal();
    throw err;
  }
  sawSignal();
  state.user = data.user;
  state.users = data.users;
  state.projects = data.projects;
  state.offers = data.offers || [];
  state.offline = false;
  notify('sidebar');
  // The copy is this person's from now on (someone else's goes, their queue too): then what waits may go.
  await keepWorkspace(data);
  const sending = syncReady();
  if (sending) sentFirst = sending.catch(() => {});
}

/**
 * The send that started when the server first said who is in (syncReady), which the views' reads
 * wait for: what was made without a signal goes before, so what they read has it. Read at once, the
 * server's version, which didn't have it yet, was drawn over it —the changes gone from the screen
 * for seconds, an afternoon's for longer, and redone twice by whoever thought them lost— until the
 * queue went. Opening the app with changes still
 * queued, or the signal back after a start without one, is when that happens.
 */
let sentFirst = null;

/** Which reading of the archived projects was asked last: an older answer, arriving late, is let go. */
let archivedRound = 0;

/**
 * The archived projects, for the fold at the sidebar's foot: the only way back to them, and to the
 * notice that a plan will delete one. They stay out of the workspace, and so out of the device's
 * copy and of everything that reads it as the projects in use. Read apart because the answer weighs
 * as much as every project, and only when they may have changed: at the start, when a project
 * changes state, and when the signal comes back. Without a signal, or with the server in trouble,
 * what was known stays and nothing is said: it is a list at the foot, not what the person came for.
 */
export async function loadArchived() {
  const round = ++archivedRound;
  try {
    const projects = await API.projects({ archived: true });
    if (round !== archivedRound) return;
    state.archived = projects.filter((p) => p.status === 'archived');
    notify('sidebar');
  } catch { /* the next start, or the signal coming back, reads them again */ }
}

/**
 * Tries to reconnect, with what the device's copy is already showing: what was made without a
 * signal goes first, so what is read next already has it.
 */
export async function retry() {
  checkSignal();
  await flush({ force: true });
  await loadWorkspace();
  await loadView({ quiet: true });
  loadArchived();
}

/** What the view on screen shows, as text: an answer that says the same draws nothing (loadView `ifChanged`). */
const shownText = () => JSON.stringify([state.overview, state.project, state.tasks, state.dependencies, state.groups]);

/**
 * The open view as the server has it now. `quiet`: without showing it loading. `ifChanged` (with
 * `quiet`): an answer that says what is already drawn, with the signal there, draws nothing again
 * (the page back into sight, a live notice, the server after the device's copy at the start): each
 * one rebuilt the whole Gantt for nothing. Never after a change made
 * here, whose drawing (a bar dragged) may not be what the state says.
 */
export async function loadView({ quiet = false, ifChanged = false } = {}) {
  // The search's results are read again for what is typed; the view it was started from waits.
  if (state.view.kind === 'search') {
    await findAgain();
    return;
  }
  if (!quiet) {
    state.loading = true;
    notify('main');
  }
  const view = { ...state.view };
  const zones = ['main', 'detail'];
  // What is drawn, read once the answer is here: a change made here meanwhile is in it.
  const unchanged = quiet && ifChanged;
  let before = null;
  const drawn = () => (unchanged && !state.loading && !state.offline ? shownText() : null);
  try {
    // What was made without a signal goes first (sentFirst), at the start and when the signal came
    // back to a start without one; once it has gone, this waits for nothing.
    await sentFirst;
    // Without a signal (known already), or a project the server doesn't know yet (made offline):
    // the device's copy at once, rather than wait for an answer that won't come.
    if (isOffline() || (view.kind === 'project' && model.isTempId(view.id))) throw new Offline();
    if (view.kind === 'overview') {
      const data = await API.overview();
      if (JSON.stringify(view) !== JSON.stringify(state.view)) return;
      before = drawn();
      state.overview = data.projects;
      state.project = null;
      state.tasks = [];
      state.dependencies = [];
      state.groups = [];
      keepRead(view, data);
    } else if (view.kind === 'project') {
      const data = await API.projectTasks(view.id);
      if (JSON.stringify(view) !== JSON.stringify(state.view)) return;
      before = drawn();
      state.project = data.project;
      state.tasks = data.tasks;
      state.dependencies = data.dependencies;
      state.groups = [];
      keepRead(view, data);
      if (followInSidebar(data.project)) zones.push('sidebar');
    } else {
      const mine = state.onlyMine;
      const data = await API.next({ mine });
      if (JSON.stringify(view) !== JSON.stringify(state.view)) return;
      before = drawn();
      state.groups = data.groups;
      state.project = null;
      state.tasks = [];
      state.dependencies = [];
      // The start opens everyone's «Next»: only that one is kept.
      if (!mine) keepRead(view, data);
    }
    answeredView = viewKey(view);
    state.unavailable = null;
    state.loading = false;
    state.offline = false;
    sawSignal();
    // The view says what it said: nothing drawn again, but the sidebar, if it was behind it (followInSidebar).
    if (before != null && shownText() === before) {
      if (zones.includes('sidebar')) notify('sidebar');
      return;
    }
    notify(...zones);
  } catch (err) {
    state.loading = false;
    const failed = ['sidebar', 'main'];
    if (err instanceof Offline) {
      if (!model.isTempId(view.id)) sawNoSignal();
      state.offline = isOffline();
      // What the device kept of this view, when what is shown is another's (a project opened now).
      // The offline banner says so: no toast repeats it.
      await placeKept(view);
    } else if (refused(err) && view.kind === 'project' && JSON.stringify(view) === JSON.stringify(state.view)) {
      // The project isn't there for this person any more (deleted, or their place in it gone): the
      // view says so, with nothing of it, nor of the project before it, to act on. The sidebar lets
      // it go with the notice that says so (main.js connectChannel), or the next workspace read.
      Object.assign(state, { unavailable: { ...view, why: 'refused' }, project: null, tasks: [], dependencies: [], detailId: null });
      failed.push('detail');
    } else if (!quiet) {
      toast(err.message, { error: true });
    }
    // The detail too: a notice's task opens from the device's copy, or closes if the copy hasn't it.
    notify(...failed, 'detail');
  }
}

/** A project the server doesn't give this person: deleted, or their place in it gone (a 403 or a 404). */
const refused = (err) => err instanceof ApiError && [403, 404].includes(err.status);

/**
 * Without a signal: the view as the device kept it, when what is drawn is not that view's (a
 * project opened now, the overview). A project made offline and never kept is drawn empty: it is.
 * One the device never kept, or let go of (it keeps the last ones opened, copy.js), is not drawn as
 * empty, nor with its sidebar figures over an empty list to add to: it says it isn't on this device
 * (unavailable 'notKept'), and so does the overview, which waited on «Loading…» for ever. The
 * signal coming back reads it as any view.
 */
async function placeKept(view) {
  const showing = view.kind === 'project'
    ? sameId(state.project?.id, view.id) && state.tasks.length > 0
    : view.kind === 'overview' ? state.overview != null : state.groups.length > 0;
  if (showing) return;
  const kept = await readView(view);
  if (JSON.stringify(view) !== JSON.stringify(state.view)) return;
  state.unavailable = null;
  if (view.kind === 'project') {
    const project = kept?.project || (model.isTempId(view.id) ? projectById(view.id) : null);
    if (!project) {
      Object.assign(state, { unavailable: { ...view, why: 'notKept' }, project: null, tasks: [], dependencies: [] });
      return;
    }
    state.project = project;
    state.tasks = kept?.tasks || [];
    state.dependencies = kept?.dependencies || [];
    state.groups = [];
  } else if (view.kind === 'overview') {
    if (kept) state.overview = kept.projects;
    else state.unavailable = { ...view, why: 'notKept' };
  } else if (kept) {
    state.groups = kept.groups || [];
  } else {
    state.unavailable = { ...view, why: 'notKept' };
  }
}

/**
 * Takes the open project from a change's answer, which brings it as reading it gives it (project,
 * tasks and dependencies: a task's PATCH, a phase's shift, a row moved or reordered, a link made or
 * taken out), instead of reading it again: one request per change instead of two. → whether it was
 * taken. It isn't, and the view is read as before, when the answer doesn't bring it (a server from
 * before it did, while a deploy goes, or an answer replayed too big to keep whole) or it isn't the
 * project being looked at (a change made from «Next», or the view changed meanwhile).
 */
function takeProject(answer) {
  const view = { ...state.view };
  if (view.kind !== 'project' || !answer?.project || answer.project.id !== view.id
    || !Array.isArray(answer.tasks) || !Array.isArray(answer.dependencies)) return false;
  const data = { project: answer.project, tasks: answer.tasks, dependencies: answer.dependencies };
  state.project = data.project;
  state.tasks = data.tasks;
  state.dependencies = data.dependencies;
  state.groups = [];
  answeredView = viewKey(view);
  state.loading = false;
  state.offline = false;
  keepRead(view, data);
  notify('main', 'detail', ...(followInSidebar(data.project) ? ['sidebar'] : []));
  return true;
}

/**
 * The open project's entry in the sidebar, as its view was just read: its progress and how many of
 * its tasks are late show there, and they move with a status chosen in the panel, a bar dropped, the
 * progress slider or a teammate's change, which read the project but not the workspace. The entry is
 * what the workspace gives of it (server/store.js serializeProject), so the project read takes its
 * place as it is, with no request more. One with a change of its own still waiting to be sent (made
 * without a signal) keeps it: the server's doesn't have it yet. → whether the sidebar changed.
 */
function followInSidebar(project) {
  if (!project) return false;
  for (const list of ['projects', 'archived']) {
    const at = state[list].findIndex((p) => sameId(p.id, project.id));
    if (at < 0) continue;
    if (state[list][at].pending || state[list][at] === project) return false;
    state[list] = state[list].map((p, i) => (i === at ? project : p));
    return true;
  }
  return false;
}

export async function refresh({ quiet = true } = {}) {
  await loadWorkspace();
  await loadView({ quiet });
}

/* ------------------------------- navigation ------------------------------- */

export function openNext() {
  state.view = { kind: 'next' };
  state.detailId = null;
  state.unavailable = null;
  notify();
  loadView();
}

export function openOverview() {
  state.view = { kind: 'overview' };
  state.detailId = null;
  state.unavailable = null;
  notify();
  loadView();
}

/**
 * Another project on screen: nothing of the one before stays meanwhile (its name and buttons in the
 * head, its tasks, its add bar), until this one's answer, or the device's copy, draws it.
 */
export function openProject(id) {
  // Opened from the sidebar, it leaves the search, as in every module.
  clearSearch();
  state.view = { kind: 'project', id: asId(id) };
  state.detailId = null;
  state.unavailable = null;
  state.project = null;
  state.tasks = [];
  state.dependencies = [];
  notify();
  loadView();
}

export function openDetail(taskId) {
  state.detailId = taskId ? asId(taskId) : null;
  notify('detail');
}

export function toggleOnlyMine() {
  state.onlyMine = !state.onlyMine;
  notify('main');
  loadView({ quiet: true });
}

/* --------------------------------- search --------------------------------- */

/** Which search was asked last: an answer to an older one, arriving late, is let go. */
let searchRound = 0;

/**
 * The sidebar's search: what it finds takes the main pane, a view of its own,
 * and emptying the field brings back the view it was started from, with its
 * task open, as it was left. Typing again while the results show searches
 * again from that same view.
 */
export function search(text) {
  state.searchText = String(text ?? '');
  if (!state.searchText.trim()) {
    leaveSearch();
    return;
  }
  if (state.view.kind === 'search') {
    findAgain();
    return;
  }
  state.searchFrom = { view: state.view, detailId: state.detailId };
  state.view = { kind: 'search' };
  state.detailId = null;
  state.found = null;
  notify();
  findAgain();
}

/** The results for what is typed now, asked of the server. */
async function findAgain() {
  const text = state.searchText.trim();
  const round = ++searchRound;
  try {
    const found = await API.search(text);
    if (round !== searchRound || state.view.kind !== 'search') return;
    state.found = { text, projects: found.projects || [], tasks: found.tasks || [] };
    state.offline = false;
  } catch (err) {
    if (round !== searchRound || state.view.kind !== 'search') return;
    if (err instanceof Offline) state.offline = true;
    else toast(err.message, { error: true });
    state.found ??= { text, projects: [], tasks: [] };
  }
  notify('main');
}

/** Back from the results to the view the search was started from: its content waited as it was. */
function leaveSearch() {
  searchRound++;
  if (state.view.kind !== 'search') return;
  const from = state.searchFrom || { view: { kind: 'next' }, detailId: null };
  state.view = from.view;
  state.detailId = from.detailId;
  state.searchFrom = null;
  state.found = null;
  notify();
  loadView({ quiet: true });
}

/** A result opened as a notice opens it: its project, and the task in it when it is one. */
export function openFound(projectId, taskId = null) {
  openProject(projectId);
  if (taskId) state.detailId = asId(taskId);
}

/* --------------------------------- actions -------------------------------- */

/**
 * A new project. Without a signal it is made on the device with a provisional id, opens empty and
 * is sent when the signal comes back; what is done in it meanwhile follows it.
 */
export async function createProject(data) {
  const id = tempId();
  const sent = await write({ method: 'POST', path: '/api/projects', body: data, tempId: id });
  if (sent.queued) {
    const project = model.newProject({ id, data, user: state.user });
    state.projects = [...state.projects, project];
    await keepProjects();
    await keepView({ kind: 'project', id }, { project, tasks: [], dependencies: [] });
    openProject(id);
    return project;
  }
  await loadWorkspace();
  openProject(sent.answer.id);
  return sent.answer;
}

export async function updateProject(id, changes) {
  const sent = await write({ method: 'PATCH', path: `/api/projects/${id}`, body: changes });
  if (!sent.queued) {
    await refresh({ quiet: false });
    // Archived or brought back, it changes sides in the sidebar.
    if (changes.status !== undefined) await loadArchived();
    return;
  }
  const changed = (p) => (sameId(p.id, id) ? { ...p, ...changes, pending: true } : p);
  state.projects = state.projects.map(changed);
  state.archived = state.archived.map(changed);
  await keepProjects();
  await keepChange(id, (view) => ({ ...view, project: view.project && { ...view.project, ...changes } }));
  notify('sidebar', 'main');
}

/** The frame's way to empty the search (the kit's clearSearch), given by main.js: the store doesn't know the frame. */
let clearSearch = () => {};
export const onOpenClearSearch = (fn) => { clearSearch = fn; };

/**
 * The sidebar's projects in the order this person dropped them (views.js dragProjects): theirs
 * alone, drawn at once and sent through the queue as any change. → what `write` answered.
 */
export async function orderProjects(order) {
  const at = new Map(order.map((id, i) => [String(id), i]));
  state.projects = [...state.projects].sort((a, b) => (at.get(String(a.id)) ?? order.length) - (at.get(String(b.id)) ?? order.length));
  notify('sidebar');
  // One made without a signal has no id of the server's yet: its place goes with the next drop.
  const ids = order.map(Number).filter((id) => id > 0);
  const sent = await write({ method: 'POST', path: '/api/projects/order', body: { ids } });
  await keepProjects();
  return sent;
}

/** To the trash: without a signal it waits in the queue, as any change. → what `write` answered. */
export async function deleteProject(id) {
  const sent = await write({ method: 'DELETE', path: `/api/projects/${id}` });
  state.view = { kind: 'next' };
  state.archived = state.archived.filter((p) => !sameId(p.id, id));
  if (!sent.queued) {
    await refresh({ quiet: false });
    return sent;
  }
  state.projects = state.projects.filter((p) => !sameId(p.id, id));
  state.groups = state.groups.map((g) => ({ ...g, tasks: g.tasks.filter((task) => !sameId(task.project_id, id)) }));
  state.detailId = null;
  await keepProjects();
  notify();
  loadView({ quiet: true });
  return sent;
}

/** Back from the trash, whole, and opened. It needs the server. */
export async function restoreProject(id) {
  await API.restoreProject(id);
  await refresh({ quiet: true });
  openProject(id);
}

/**
 * Creates a task. Returns null if it could not, so that the caller can bring
 * back what had been typed: losing the text and on top of that not knowing why
 * is the worst possible combination in the action that is repeated the most.
 * Without a signal it is made on the device and sent when the signal comes back.
 */
export async function createTask(projectId, data) {
  const id = tempId();
  try {
    const sent = await sending(projectId, {
      method: 'POST', path: `/api/projects/${projectId}/tasks`, body: data, tempId: id,
    });
    if (sent.queued) {
      await keepChange(projectId, (view) => model.newTask(view, { id, data, user: state.user, users: state.users }));
      return taskById(id) || { id, ...data };
    }
    await refresh({ quiet: true });
    return sent.answer;
  } catch (err) {
    toast(err.message, { error: true });
    return null;
  }
}

/**
 * Changes a task showing it at once and confirming it afterwards. If the server
 * says no, it is undone and explained: nothing stays half done without it
 * being noticed. Without a signal it stays as it is shown, and is sent later.
 *
 * `{ shown: true }`: what the change looks like is already on the screen —a bar of the chart was
 * dropped where it says—, so the view isn't drawn for it now, only once the server answers: the
 * chart is drawn once per drop, not twice. The open task's panel still shows it at once.
 */
export async function updateTask(taskId, changes, { shown = false } = {}) {
  const task = taskById(taskId);
  if (!task) return null;
  const copy = { ...task };
  Object.assign(task, changes);
  if (!shown) notify('main', 'detail');
  else if (sameId(state.detailId, task.id)) notify('detail');
  const projectId = task.project_id ?? state.project?.id;
  try {
    const sent = await sending(projectId, { method: 'PATCH', path: `/api/tasks/${task.id}`, body: changes });
    if (sent.queued) {
      await keepChange(projectId, (view) => model.changeTask(view, task.id, changes, state.users));
      return taskById(task.id);
    }
    // The server recomputes phases, progress and states, and says how they are in its answer:
    // that is drawn, instead of guessing here what changed in a chain. Without it, read again.
    if (!takeProject(sent.answer)) await loadView({ quiet: true });
    return sent.answer;
  } catch (err) {
    Object.assign(task, copy);
    toast(err.message, { error: true });
    notify('main', 'detail');
    return null;
  }
}

/**
 * The status a task's round check, or its row's swipe to the right, leaves it in: done, or to do
 * again (the server keeps it at 90 %). The swipe names it with these same words, so the label and
 * what happens can't part ways.
 */
export const toggledStatus = (task) => (task.status === 'done' ? 'todo' : 'done');

export async function toggleTaskDone(taskId) {
  const task = taskById(taskId);
  if (!task) return;
  await setTaskStatus(taskId, toggledStatus(task));
}

/**
 * A task to another status: a card dropped on another column of the board, or its round check.
 * Finishing one, or opening it again, changes the project's progress in the sidebar too, so the
 * workspace is read again then; between two open statuses only the task changes.
 */
export async function setTaskStatus(taskId, status) {
  const task = taskById(taskId);
  if (!task || task.status === status) return;
  const finishing = (task.status === 'done') !== (status === 'done');
  await updateTask(taskId, { status });
  if (finishing && !isOffline()) await loadWorkspace().catch(() => {});
}

/**
 * The project's board limits (Kanban's work in progress), whole: `limits` as board-model.js's
 * withLimit leaves them. Shown at once; the server keeps the rest of the settings as they were.
 */
export async function setWipLimits(projectId, limits) {
  const project = sameId(state.project?.id, projectId) ? state.project : projectById(projectId);
  if (!project) return;
  const before = project.settings;
  const settings = { ...(before || {}), wip_limits: limits };
  project.settings = settings;
  notify('main');
  try {
    await updateProject(projectId, { settings });
  } catch (err) {
    project.settings = before;
    notify('main');
    throw err;
  }
}

/** A task's siblings, in the order they are seen. */
export const siblingsOf = (task) =>
  state.tasks.filter((other) => sameId(other.parent_id, task.parent_id) || (other.parent_id == null && task.parent_id == null));

/**
 * Moves a task up or down among its siblings.
 *
 * It only reorders within the same parent: mixing levels while dragging is
 * where these things become unpredictable, and to change phase there is
 * already the drop-down in the panel.
 */
export async function moveTaskBy(taskId, direction) {
  const task = taskById(taskId);
  if (!task || !state.project) return;
  const siblings = siblingsOf(task);
  const from = siblings.findIndex((other) => sameId(other.id, task.id));
  const to = from + direction;
  if (from < 0 || to < 0 || to >= siblings.length) return;

  const ids = siblings.map((other) => other.id);
  [ids[from], ids[to]] = [ids[to], ids[from]];
  const projectId = state.project.id;
  try {
    const sent = await sending(projectId, {
      method: 'POST', path: `/api/projects/${projectId}/reorder`, body: { parent_id: task.parent_id, ids },
    });
    if (sent.queued) await keepChange(projectId, (view) => model.reorderTasks(view, task.parent_id, ids));
    // Its answer brings the project as reading it gives it: drawn from it, one request per arrow.
    else if (!takeProject(sent.answer)) await loadView({ quiet: true });
  } catch (err) {
    toast(err.message, { error: true });
  }
}

/** Where a task is now, as repositionTask takes it: its phase, and the sibling after it (null: the last). */
export function placeOf(task) {
  const siblings = siblingsOf(task);
  const at = siblings.findIndex((other) => sameId(other.id, task.id));
  return { parent_id: task.parent_id ?? null, before_id: at < 0 ? null : siblings[at + 1]?.id ?? null };
}

/** The same phase, or both at the top level. */
const samePhase = (a, b) => (a == null ? b == null : sameId(a, b));

/**
 * A task gone to another phase, as Tasks and Notes say a move: where it went, with an Undo that
 * takes it back to where it was, its place among its siblings too.
 * Moving it within its phase says nothing: what changed is in sight.
 */
function sayMoved(task, from, parentId) {
  if (samePhase(from.parent_id, parentId)) return;
  const phase = parentId == null ? null : taskById(parentId);
  undoToast(phase
    ? t('store.taskMoved', { title: task.title, phase: phase.title })
    : t('store.taskMovedOut', { title: task.title }),
  () => repositionTask(task.id, from, { quiet: true }));
}

/**
 * Another phase from the panel's "Inside" (`detail.placement.parent`): the change is the task's own (updateTask), and it
 * says so with an Undo as a drag does.
 */
export async function changePhase(taskId, parentId) {
  const task = taskById(taskId);
  if (!task) return null;
  const from = placeOf(task);
  const answer = await updateTask(taskId, { parent_id: parentId });
  if (answer) sayMoved(task, from, parentId);
  return answer;
}

/**
 * Takes a task to another place in the tree: another phase, another position,
 * or both.
 *
 * `before_id` names the sibling in front of which it lands, and `null` sends it
 * to the end. It is what the drag produces, and also what keeps two people
 * moving things at the same time from treading on each other: the place is said
 * with a name, not with a number that depends on how the list was a moment ago.
 */
export async function repositionTask(taskId, { parent_id = null, before_id = null } = {}, { quiet = false } = {}) {
  const task = taskById(taskId);
  if (!task) return false;
  const projectId = task.project_id ?? state.project?.id;
  const from = placeOf(task);
  try {
    const sent = await sending(projectId, {
      method: 'POST', path: `/api/tasks/${task.id}/move`, body: { parent_id, before_id },
    });
    if (sent.queued) {
      await keepChange(projectId, (view) => model.moveTask(view, task.id, { parent_id, before_id }));
    } else if (!takeProject(sent.answer)) {
      // The server repositions dates and progress of the phases involved —the origin and the
      // target—, and says how they are in its answer: that is drawn instead of guessed here, and
      // only a server that doesn't bring the project there is read again.
      await loadView({ quiet: true });
    }
    if (!quiet) sayMoved(task, from, parent_id);
    return true;
  } catch (err) {
    toast(err.message, { error: true });
    await loadView({ quiet: true });
    return false;
  }
}

/**
 * Shifts a task and its whole breakdown by the days it is told.
 *
 * Dragging a phase across the diagram ends up here and not in `updateTask`: a
 * phase's dates come from its parts, so writing over them would move nothing.
 * What moves is the block, and the phase comes out of it again.
 */
export async function shiftTask(taskId, days) {
  if (!days) return false;
  const task = taskById(taskId);
  const projectId = task?.project_id ?? state.project?.id;
  try {
    // Its answer carries the project as reading it gives it, figures and dependencies included,
    // which a shift changes too. A server from before that only sent the tasks: read anew, once.
    const sent = await sending(projectId, { method: 'POST', path: `/api/tasks/${taskId}/shift`, body: { days } });
    if (sent.queued) {
      await keepChange(projectId, (view) => model.shiftTask(view, taskId, days));
      return true;
    }
    if (!takeProject(sent.answer)) await loadView({ quiet: true });
    return true;
  } catch (err) {
    toast(err.message, { error: true });
    await loadView({ quiet: true });
    return false;
  }
}

/**
 * To the project's trash, with its whole breakdown: nothing is asked, and Undo brings it back as
 * the trash does (restoreTask). Without a signal it waits in the queue and isn't in the trash
 * yet, so there is nothing to bring back: it only says so, as a project deleted offline.
 */
export async function deleteTask(taskId) {
  const task = taskById(taskId);
  if (!task) return;
  const projectId = task.project_id ?? state.project?.id;
  const wasOpen = sameId(state.detailId, taskId);
  const said = t('store.taskDeleted', { title: task.title });
  try {
    const sent = await sending(projectId, { method: 'DELETE', path: `/api/tasks/${task.id}` });
    if (wasOpen) state.detailId = null;
    if (sent.queued) {
      state.groups = state.groups.map((g) => ({ ...g, tasks: g.tasks.filter((other) => !sameId(other.id, task.id)) }));
      await keepChange(projectId, (view) => model.removeTask(view, task.id));
      notify();
      toast(said);
    } else {
      await refresh({ quiet: true });
      undoToast(said, () => restoreTask(task.id));
    }
  } catch (err) {
    toast(err.message, { error: true });
  }
}

/**
 * Back from its project's trash, as the trash dialog brings it: a phase with the parts that went
 * with it, and their links that still fit (server/store.js restoreTask). Its rows come back where
 * the person is looking, and no detail opens, even if it was open when it went: on a phone that
 * detail is a screen of its own, which covered the list Undo was pressed on. It needs the server.
 */
export async function restoreTask(taskId) {
  try {
    const answer = await API.restoreTask(taskId);
    await refresh({ quiet: true });
    if (answer?.dropped) toast(t('trash.restoredDropped', { name: answer.title, n: answer.dropped }));
  } catch (err) {
    toast(err.message, { error: true });
  }
}

/* ----------------------- dependencies and scheduling ---------------------- */

/** Whether `projectId` is the project on screen: what a change of it answers is drawn there. */
const looking = (projectId) => state.view.kind === 'project' && sameId(state.view.id, projectId);

/**
 * Links two tasks of `projectId`, the open project by default. Another one is the Undo of a link
 * taken out (deleteDependency) pressed after leaving its project: made all the same, and drawn
 * only where it shows.
 *
 * Its answer brings the project as reading it gives it (server/api.js, projectView), its head's
 * figures too: a link may leave a conflict, and the head counts it and offers to adjust the dates.
 * The project is drawn from it; a server that doesn't bring it there is read again.
 */
export async function createDependency(data, projectId = state.project?.id) {
  if (projectId == null) return null;
  const id = tempId();
  try {
    const sent = await sending(projectId, {
      method: 'POST', path: `/api/projects/${projectId}/dependencies`, body: data, tempId: id,
    });
    if (sent.queued) {
      let made = null;
      await keepChange(projectId, (view) => {
        const { view: next, dependency } = model.addDependency(view, { id, data });
        made = dependency;
        return next;
      });
      return made;
    }
    if (looking(projectId) && !takeProject(sent.answer)) await loadView({ quiet: true });
    return sent.answer?.dependency ?? null;
  } catch (err) {
    // The refusals here explain what is going on (a cycle, a phase, a repeated
    // link), so the server's message is shown as it is.
    toast(err.message, { error: true, duration: 7000 });
    return null;
  }
}

/**
 * Takes a link out. It has no trash (the server deletes it), and still nothing is asked: Undo
 * makes it again, the same —its two tasks, its kind and its wait— through createDependency,
 * which queues it as any link, so it also works without a signal. Drawn from its answer, as
 * making one: the conflict it may end leaves the head with it.
 */
export async function deleteDependency(depId) {
  const project = state.project;
  if (!project) return;
  const dep = state.dependencies.find((d) => sameId(d.id, depId));
  try {
    const sent = await sending(project.id, {
      method: 'DELETE', path: `/api/projects/${project.id}/dependencies/${depId}`,
    });
    if (sent.queued) {
      await keepChange(project.id, (view) => model.removeDependency(view, depId));
    } else if (looking(project.id) && !takeProject(sent.answer)) {
      await loadView({ quiet: true });
    }
    if (dep) {
      const again = {
        predecessor_id: dep.predecessor_id, successor_id: dep.successor_id, type: dep.type, lag_days: dep.lag_days ?? 0,
      };
      undoToast(t('detail.deps.removed'), () => createDependency(again, project.id));
    }
  } catch (err) {
    toast(err.message, { error: true });
  }
}

export const previewReschedule = () => API.reschedule(state.project.id, false);

export async function applyReschedule() {
  const res = await API.reschedule(state.project.id, true);
  await refresh({ quiet: true });
  return res;
}

export async function addMember(projectId, userId, role) {
  await API.addMember(projectId, userId, role);
  await refresh({ quiet: false });
}

/** A new role for someone in a project's team, or offered a place in it. → their row, as the share dialog shows it. */
export async function setMemberRole(projectId, userId, role) {
  const row = await API.setMemberRole(projectId, userId, role);
  await refresh({ quiet: false });
  return row;
}

export async function removeMember(projectId, userId) {
  await API.removeMember(projectId, userId);
  await refresh({ quiet: false });
}

/**
 * Turns a project's public page on, or reads it if it is on: → { url, since, embed }, `embed`
 * whether the owner's plan lets the page go in another website. The project's `public_url` follows.
 */
export async function openPublic(projectId) {
  const answer = await API.openPublic(projectId);
  await refresh({ quiet: true });
  return answer;
}

/**
 * The page's link (null while off) and what the plan allows, read again for the dialog without
 * changing it: a POST would turn on again a page switched off from another device.
 */
export const readPublic = (projectId) => API.readPublic(projectId);

/** Turns it off: the link stops working at once. */
export async function closePublic(projectId) {
  await API.closePublic(projectId);
  await refresh({ quiet: true });
}

/**
 * An offer that is gone meanwhile (taken back, or its project deleted): accepting or declining it
 * answers 404 (`no_pending_invitation`, or the project isn't there).
 */
export const offerGone = (err) => err?.status === 404;

/** Without signal: an offer is answered only with the server, so its buttons are greyed out. */
export const offersOffline = () => Boolean(state.offline) || globalThis.navigator?.onLine === false;

/**
 * An offer that is gone leaves the sidebar at once, instead of staying there to be pressed again;
 * the offers are asked for again behind it, in case more changed (a reload that fails is the live
 * channel's to bring).
 */
export function dropOffer(projectId) {
  state.offers = (state.offers || []).filter((o) => !sameId(o.id, projectId));
  notify('sidebar');
  loadWorkspace().catch(() => {});
}

/** Answers an offer; one that is gone is dropped (dropOffer) and the 404 goes on to whoever asked. */
async function answerOffer(projectId, request) {
  try {
    await request(projectId);
  } catch (err) {
    if (offerGone(err)) dropOffer(projectId);
    throw err;
  }
}

/** Accepts a place offered in a project, and opens it. */
export async function acceptOffer(projectId) {
  await answerOffer(projectId, API.acceptOffer);
  await loadWorkspace();
  openProject(projectId);
}

/** Declines a place offered in a project: the offer goes. */
export async function declineOffer(projectId) {
  await answerOffer(projectId, API.declineOffer);
  await loadWorkspace();
}

/** Leaves a project one takes part in (not one's own): it goes from the list, and «Next» opens. */
export async function leaveProject(projectId) {
  await API.removeMember(projectId, state.user.id);
  state.archived = state.archived.filter((p) => !sameId(p.id, projectId));
  await loadWorkspace();
  openNext();
}
