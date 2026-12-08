/**
 * The device's copy kept up to date while Projects is not on screen (Cronum Work).
 *
 * Cronum Work mounts its modules in one page, and a module that is not on screen —never mounted
 * this session, or mounted with its window paused— does not follow its live notices: its copy
 * (copy.js) would grow old, and opened later without a signal it would show old data, and the
 * changes made from it would collide with what others did meanwhile. So the shell calls
 * refreshDevice() for each module not on screen: once idle, back to the foreground, when the
 * signal returns, and on the module's notices. It writes only the copy: nothing is drawn, nothing
 * of the mounted app's state is touched, but for what its own queue does. A paused Projects reads
 * nothing for its notices meanwhile: it notes what they named and reads that once on resume
 * (main.js readAgain, catchUp), so the same request isn't made twice, here and by its window.
 *
 * Before that, what Projects left in its queue (sync.js) goes: the shell mounts only the module on
 * screen, and changes made in Projects without a signal, then left for another module, waited until
 * Projects was opened again on this device. Mounted with its window put
 * away, its own queue sends them, and its handlers keep its state as they always do; off the page,
 * only what the server takes cleanly goes (sync.js sendAway), and a conflict or a refusal waits for
 * Projects, which settles it with the person in front.
 *
 * What it brings up to date is only what the copy already keeps, and only the copy of the person
 * the shell says is signed in: someone else's, or none, is left as it is. A copy that holds changes
 * still waiting in the outbox is the person's own edits drawn ahead of the server, and is not
 * written over: the server's version is read once they have gone.
 */
import { API, ApiError, SessionExpired } from './api.js';
import { deviceStore, STORE, swapKeptId, statsKey } from './copy.js';
import { isTempId, asId, swapId } from './offline-model.js';
import { onThePage, flush, sendAway } from './sync.js';
import { today } from './util.js';

/** At most this many requests per call: the workspace, «Next», the overview, the projects kept, the dashboard. */
export const MAX_REQUESTS = 15;

/** Whose the copy is: its workspace's person, or null (none, or not well formed). */
async function ownerOf(store) {
  const workspace = await store.get(STORE, 'workspace');
  const id = workspace?.user?.id;
  return id != null && workspace.owner === id ? id : null;
}

/**
 * The records of the copy that hold changes still waiting to be sent (the outbox, in the same
 * database). A project's change is drawn in that project's copy and in «Next» (store.js
 * keepChange); a project's own (made, renamed, deleted) in the workspace too. A task's change names
 * the task, not its project: its project is the kept one that has it. A change of a kind not known
 * here holds everything. → a Set of keys, with '*' for everything.
 */
async function heldKeys(store, projectKeys) {
  const held = new Set();
  if (!(await store.count('outbox'))) return held;
  const tasks = new Set();
  held.add('next');
  for (const [, op] of await store.entries('outbox')) {
    const path = String(op?.path || '').split('?')[0];
    const own = /^\/api\/projects(?:\/([^/]+))?$/.exec(path);
    const inside = /^\/api\/projects\/([^/]+)\//.exec(path);
    const task = /^\/api\/tasks\/([^/]+)/.exec(path);
    if (own) {
      held.add('workspace');
      if (own[1]) held.add(`project:${own[1]}`);
    } else if (inside) held.add(`project:${inside[1]}`);
    else if (task) tasks.add(task[1]);
    else return new Set(['*']);
  }
  if (tasks.size) {
    for (const key of projectKeys) {
      const kept = await store.get(STORE, key);
      if ((kept?.tasks || []).some((t) => tasks.has(String(t.id)))) held.add(key);
    }
  }
  return held;
}

/**
 * What the copy keeps of this person that a call brings up to date, in the order it is asked:
 * the workspace, «Next», the overview, each project kept (the last opened first) with the
 * dashboard right after its project. With notices, the workspace and the views of every project
 * («Next», the overview), and only the projects they name.
 */
async function plan(store, owner, named) {
  const own = async (key) => {
    const record = await store.get(STORE, key);
    return record?.owner === owner ? record : null;
  };
  const steps = [{ key: 'workspace' }];
  if (await own('next')) steps.push({ key: 'next' });
  if (await own('overview')) steps.push({ key: 'overview' });
  const stats = await own('stats');
  const ids = (await own('projects'))?.ids || [];
  for (const id of ids) {
    if (isTempId(id) || (named && !named.has(String(id))) || !(await own(`project:${id}`))) continue;
    steps.push({ key: `project:${id}`, id });
    if (stats && String(stats.id) === String(id)) steps.push({ key: 'stats', id });
  }
  return steps;
}

/**
 * What waits in the queue, sent before the copy is brought, so what is read has it. Mounted, by its
 * own queue, with its rules. Off the page, only a queue that is this person's (`queue-owner`, which
 * copy.js keepWorkspace writes with the copy: the changes carry no owner of their own) and only
 * while the server says this same person is signed in, asked now: the session may have changed in
 * another tab since the shell asked. A creation that goes gets its real id in the copy too, as
 * store.js adoptId does with Projects on the page, so a change made to it later goes to the right
 * place. Anything that goes wrong here leaves the queue for later, and the refresh goes on.
 */
async function sendQueued(store, owner) {
  try {
    if (!(await store.count('outbox'))) return;
    if (onThePage()) {
      await flush({ force: true });
      return;
    }
    if ((await store.get('meta', 'queue-owner')) !== owner) return;
    if ((await API.me())?.user?.id !== owner) return;
    await sendAway({
      owner,
      onCreated: async ({ tempId: from, id }) => {
        if ((await ownerOf(store)) === owner) await swapKeptId(from, asId(String(id)), swapId, owner);
      },
    });
  } catch { /* it waits: Projects' queue, or the next call, sends it */ }
}

/** A project the server no longer gives this person: deleted, or their place in it gone. */
const gone = (err) => err instanceof ApiError && !(err instanceof SessionExpired) && [403, 404].includes(err.status);

/**
 * Brings this device's copy of Projects up to date with the server, without drawing anything:
 * for Cronum Work's shell, for a module that is not on screen. What Projects left queued goes
 * first (sendQueued).
 *
 * `user` is the person signed in (the host's /api/auth/me): only their copy is written, and a copy
 * of someone else's, or none, is left alone. `events` are Projects' live notices since the last
 * call (`[{ event, id, data }]`); null brings up to date everything the copy keeps. Nothing is
 * asked without a signal, at most MAX_REQUESTS per call. All is asked first and written after, so
 * a signal lost half way (Offline, thrown) leaves the copy as it was.
 *
 * @param {{ user: { id: number }, events?: Array<{ event: string, id?: string, data?: object }>|null }} options
 */
export async function refreshDevice({ user, events = null } = {}) {
  if (globalThis.navigator?.onLine === false) return;
  const owner = user?.id;
  if (owner == null) return;
  const store = deviceStore();
  await sendQueued(store, owner);
  if ((await ownerOf(store)) !== owner) return;

  // A link of a task changed (Cronum Work): the copy keeps no links, nothing to bring.
  const news = events && events.filter((e) => e?.event !== 'links');
  if (news && !news.length) return;
  const named = news && new Set(news.map((e) => e.data?.project_id).filter((id) => id != null).map(String));
  const steps = await plan(store, owner, named);

  // Asked in order until the cap; the dashboard only with its project, whose change dates its figures.
  const answers = new Map();
  let asked = 0;
  for (const step of steps) {
    if (asked >= MAX_REQUESTS) break;
    if (step.key === 'stats' && !answers.get(`project:${step.id}`)?.project) continue;
    asked += 1;
    try {
      if (step.key === 'workspace') answers.set(step.key, await API.bootstrap());
      else if (step.key === 'next') answers.set(step.key, await API.next());
      else if (step.key === 'overview') answers.set(step.key, await API.overview());
      else if (step.key === 'stats') answers.set(step.key, await API.stats(step.id));
      else answers.set(step.key, await API.projectTasks(step.id));
    } catch (err) {
      if (!(err instanceof ApiError) || err instanceof SessionExpired) throw err;
      if (step.id != null && step.key !== 'stats' && gone(err)) answers.set(step.key, { gone: true });
      // Any other refusal: that record stays as it was, and the rest goes on.
    }
  }

  // The server's session must be this same person's, and the copy still theirs after the wait.
  const workspace = answers.get('workspace');
  if (workspace && workspace.user?.id !== owner) return;
  if ((await ownerOf(store)) !== owner) return;
  const held = await heldKeys(store, steps.filter((s) => s.key.startsWith('project:')).map((s) => s.key));
  if (held.has('*')) return;

  for (const step of steps) {
    const data = answers.get(step.key);
    if (!data || held.has(step.key) || (step.key === 'stats' && held.has(`project:${step.id}`))) continue;
    if (step.key === 'workspace') {
      await store.put(STORE, 'workspace', { owner, user: data.user, users: data.users, projects: data.projects });
    } else if (step.key === 'next') {
      await store.put(STORE, 'next', { owner, groups: data.groups });
    } else if (step.key === 'overview') {
      await store.put(STORE, 'overview', { owner, projects: data.projects });
    } else if (step.key === 'stats') {
      // For the day they were counted too (copy.js statsKey), as the dashboard keys them.
      const { project } = answers.get(`project:${step.id}`);
      await store.put(STORE, 'stats', { owner, id: step.id, key: statsKey(project, today()), data });
    } else if (!(await store.get(STORE, step.key))) {
      // Let go meanwhile (copy.js keeps the last KEPT_PROJECTS): not brought back.
    } else if (data.gone) {
      await store.delete(STORE, step.key);
      const kept = await store.get(STORE, 'projects');
      if (kept?.owner === owner) {
        await store.put(STORE, 'projects', { owner, ids: kept.ids.filter((id) => String(id) !== String(step.id)) });
      }
    } else {
      await store.put(STORE, step.key, {
        owner, id: step.id, project: data.project, tasks: data.tasks, dependencies: data.dependencies,
      });
    }
  }
}
