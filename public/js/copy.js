/**
 * What this device keeps of the last thing downloaded, to draw the app at once.
 *
 * On opening Projects —coming from another module of Cronum Work, or starting
 * the installed app— the frame and the view are drawn from here before any
 * answer of the server, and drawn again in place when it answers. Without a
 * network it is also what can be consulted. It is always someone's: every
 * record carries the id of the person it was downloaded for, and only the
 * records of the person whose workspace it is are given back. Signing out, or
 * a session the server no longer takes, forgets it whole.
 *
 * In IndexedDB (the kit's local.js, database `proyectos-local`), not in
 * localStorage: a big project does not fit in its few megabytes, and writing
 * there blocks the page on every change. Until 0.36 it was `projects.snapshot`
 * in localStorage, moved here once on the first start after; a copy still
 * there is no longer read —it held nothing the server hasn't, the queue came
 * later—, and signing out forgets it with the rest.
 *
 * Records of the store `copy`:
 *   workspace    → { owner, user, users, projects }   what /api/bootstrap answered
 *   next         → { owner, groups }                   «Next», everyone's tasks
 *   project:<id> → { owner, id, project, tasks, dependencies }   each of the projects opened last
 *   projects     → { owner, ids }                     which ones, the last opened first (KEPT_PROJECTS)
 *   overview     → { owner, projects }                the overview
 *   stats        → { owner, id, key, data }            the last dashboard
 * Whatever else a device's store holds, a record of an earlier version among it, goes with the
 * store when its person signs out or someone else signs in.
 *
 * The same database keeps the kit's outbox (sync.js): the changes made without a signal. They are
 * someone's too (`meta.queue-owner`), and go with the copy when someone else signs in on this
 * device. Those rules are the kit's, the same in every module that draws from its copy (local.js
 * createDeviceCopy), here on Projects' records; so is the patience with an IndexedDB that hangs.
 */
import { deviceLocal, inTime, drawableFor } from '../suite/local.js';

/** The store of the copy's records (fresh.js writes them too, while Projects is not on screen). */
export const STORE = 'copy';
/** The copy of before 0.36, in localStorage: only forgotten now (forgetCopy). */
const OLD_KEY = 'projects.snapshot';
/** Whose the changes waiting are, kept apart from the copy: a session gone forgets the copy, not this. */
const QUEUE_OWNER = 'queue-owner';
/** How many projects the device keeps, to open them without a signal: the ones opened last. */
export const KEPT_PROJECTS = 12;

let local = null;
/** Whose the copy is: undefined until it is read, null when there is none. */
let owner;

/**
 * The device's store: IndexedDB, or memory where the browser refuses it (a private window). One
 * that doesn't open in the kit's patience (IndexedDB can hang: a blocked upgrade, a browser's bug)
 * is as if there were none, and the app starts without it.
 */
function device() {
  local ??= deviceLocal('proyectos', [STORE]);
  return local;
}

/** The kit's rules of whose the copy is, on Projects' records: the account is the workspace's. */
const ownership = () => device().deviceCopy({ stores: [STORE], account: null, outbox: QUEUE_OWNER });

/** The device's store, for the queue of changes (sync.js), which lives in the same database. */
export const deviceStore = () => device();

/** For the tests: another store (memoryLocal()), and nothing known about whose. */
export function useLocal(store) {
  local = store;
  owner = undefined;
}

const idOf = (user) => (user && user.id != null ? user.id : null);

/**
 * The copy, or null when there is none (the first time, signed out, a private
 * window). → { user, users, projects, next, project, stats }, where the last
 * three are null when the device has none of this person.
 *
 * `whose`: who Cronum Work's shell says is signed in, when it knows. A copy of
 * someone else (their session ended while Projects wasn't open, then another
 * person signed in) is not given, not even for the moment the server takes, and
 * nothing of it is read meanwhile (readView): keepWorkspace lets go of it, and
 * of the changes they left unsent, once the server says who is in. Not waited for past the
 * kit's patience, as every read the
 * start waits for.
 */
export async function readCopy({ whose = null } = {}) {
  const read = async () => {
    const store = device();
    const workspace = await store.get(STORE, 'workspace');
    const id = idOf(workspace?.user);
    owner = id;
    if (id == null || workspace.owner !== id) return null;
    if (!drawableFor(id, whose)) {
      owner = null;
      return null;
    }
    const [next, recent, stats] = await Promise.all(['next', 'projects', 'stats'].map((key) => store.get(STORE, key)));
    const own = (record) => (record && record.owner === id ? record : null);
    const last = own(recent)?.ids?.[0];
    const project = last != null ? await store.get(STORE, `project:${last}`) : null;
    return {
      user: workspace.user,
      users: workspace.users || [],
      projects: workspace.projects || [],
      next: own(next),
      project: own(project),
      stats: own(stats),
    };
  };
  return inTime(read());
}

/**
 * What /api/bootstrap answered. Someone else's copy goes first: a device shared
 * by two people never keeps one's projects under the other's name.
 */
export async function keepWorkspace({ user, users, projects }) {
  const id = idOf(user);
  if (id == null) return;
  try {
    const store = device();
    // Not known (not read yet, or someone else's not given, readCopy): whose the store says.
    const was = owner == null ? idOf((await store.get(STORE, 'workspace'))?.user) : owner;
    // Whose it is from now on, before clearing: a view kept meanwhile is already this person's.
    owner = id;
    // Someone else's: their copy goes, and the changes they left unsent too (never sent as this person).
    await ownership().claim(user, { was });
    await store.put(STORE, 'workspace', { owner: id, user, users, projects });
  } catch { /* no room, or no IndexedDB: the app works without a copy */ }
}

/** A view the start may open: «Next» (everyone's, not only mine) or a project. */
export async function keepView(view, data) {
  if (owner == null) return;
  const id = owner;
  try {
    if (view.kind === 'next') {
      await device().put(STORE, 'next', { owner: id, groups: data.groups });
    } else if (view.kind === 'project') {
      const store = device();
      await store.put(STORE, `project:${view.id}`, {
        owner: id, id: view.id, project: data.project, tasks: data.tasks, dependencies: data.dependencies,
      });
      const kept = await store.get(STORE, 'projects');
      const before = kept?.owner === id ? kept.ids : [];
      const ids = [view.id, ...before.filter((other) => String(other) !== String(view.id))];
      for (const old of ids.slice(KEPT_PROJECTS)) await store.delete(STORE, `project:${old}`);
      await store.put(STORE, 'projects', { owner: id, ids: ids.slice(0, KEPT_PROJECTS) });
    } else if (view.kind === 'overview') {
      await device().put(STORE, 'overview', { owner: id, projects: data.projects });
    }
  } catch { /* the same */ }
}

/**
 * A view as this device kept it, or null: a project ({ project, tasks, dependencies }), «Next»
 * ({ groups }) or the overview ({ projects }). What opens without a signal.
 */
export async function readView(view) {
  if (owner == null) return null;
  const id = owner;
  const key = view.kind === 'project' ? `project:${view.id}` : view.kind === 'overview' ? 'overview' : 'next';
  const record = await inTime(device().get(STORE, key));
  return record && record.owner === id ? record : null;
}

/**
 * Something created offline got its real id (sync.js): every copy that names it names the real one,
 * so a change made to it on a later day without a signal goes to the right place. A project's own
 * copy moves to its new key. `whose`: the person whose copy it is, when Projects isn't on the page
 * to know it (fresh.js, which has made sure the copy is theirs).
 */
export async function swapKeptId(from, to, swap, whose = owner) {
  if (whose == null) return;
  try {
    const store = device();
    const kept = await store.get(STORE, 'projects');
    const keys = ['workspace', 'next', 'overview', ...(kept?.ids || []).map((id) => `project:${id}`)];
    for (const key of keys) {
      const record = await store.get(STORE, key);
      const swapped = record && swap(record, from, to);
      if (!swapped || swapped === record) continue;
      if (key === `project:${from}`) {
        await store.put(STORE, `project:${to}`, swapped);
        await store.delete(STORE, key);
      } else {
        await store.put(STORE, key, swapped);
      }
    }
    if (kept?.ids) await store.put(STORE, 'projects', swap(kept, from, to));
  } catch { /* the same */ }
}

/**
 * What a dashboard's figures are for (the `key` of `stats`): its project, when it last changed, and
 * the day they were counted. What is overdue or in progress, and the burndown's real line, move with
 * the day as much as with the project: kept by the project alone, a dashboard opened on Tuesday with
 * nothing touched since Monday showed Monday's. `day` is the
 * person's today (util.js today), which a key of another day never matches, so it is read again.
 */
export const statsKey = (project, day) => `${project.id}:${project.updated_at}:${day}`;

/** A project's dashboard, with the key its figures are for (statsKey). */
export async function keepStats(projectId, key, data) {
  if (owner == null) return;
  try {
    await device().put(STORE, 'stats', { owner, id: projectId, key, data });
  } catch { /* the same */ }
}

/**
 * Signing out, or the session gone: nothing of this person stays on the device. With the session
 * gone (`keepQueue`), the changes they made without a signal stay, still marked as theirs
 * (`queue-owner`): signing in again they are sent, and someone else signing in wipes them.
 */
export async function forgetCopy({ keepQueue = false } = {}) {
  owner = null;
  // Nothing reads it, but a browser that used Projects before 0.36 may still hold it, and it is a
  // person's projects: it must not stay behind them.
  try { globalThis.localStorage?.removeItem(OLD_KEY); } catch { /* private mode */ }
  // Not waited for past the kit's patience: it is done once the device answers.
  await inTime(ownership().forget({ outbox: !keepQueue }));
}
