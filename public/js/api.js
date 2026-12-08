/**
 * API client: the suite's (suite/api.js), with Projects' routes and sentences.
 *
 * Its errors are the kit's — `Offline` (no way to talk to the server),
 * `SessionExpired` (a 401) and `ApiError` (the server's code and details) — and
 * each carries its sentence in the interface language as its message, which is
 * what the views show. A read whose answer hasn't started after PATIENCE_MS
 * counts as no network: the view stays on the device's copy (copy.js) rather
 * than wait without end on a weak signal (patiently, below).
 */
import { t } from '../suite/i18n.js';
import { at } from '../suite/base.js';
import {
  api, setPatience, Offline, SessionExpired, ApiError, errorMessage as kitErrorMessage,
} from '../suite/api.js';

export { Offline, SessionExpired, ApiError };

/**
 * How long a read, or a write that may be sent again, waits for its answer to start (its status and
 * headers). Told to the kit by each call too (importing Projects changes nothing), so the kit's own
 * pieces wait as long, for the whole of theirs.
 */
export const PATIENCE_MS = 8000;
/** A read that gave up waiting for that start waits twice as long its next time, up to this. */
const PATIENCE_MAX_MS = 60000;
/** Once an answer has started, the rest of it may take this long: past it, a connection stuck half way. */
const BODY_MS = 120000;
/** The longer wait of each read (its method and path) that gave up last time; it goes once answered. */
const longer = new Map();

/**
 * The sentence of an error: the kit's (`errors.<code>`, the field named in the
 * language) with what is Projects' own — a dependency cycle comes with the
 * titles that close it, as a list.
 */
export function errorMessage(err) {
  if (err instanceof Offline) return t('errors.offline');
  if (err instanceof SessionExpired) return t('app.sessionExpired');
  if (err instanceof ApiError && !err.data?.error) return t('app.httpError', { status: err.status });
  const path = err?.data?.path;
  return kitErrorMessage(Array.isArray(path)
    ? { code: err.code, data: { ...err.data, path: path.join(' → ') } } : err);
}

/**
 * Every call. A 401 is told to main.js, which starts again and asks to sign in
 * (under Projects' own name: in Cronum Work the other modules live in the same
 * window); every error leaves with its sentence.
 */
const unauthorized = (res) => {
  if (res.status === 401) window.dispatchEvent(new CustomEvent('projects:unauthorized'));
};
const client = api.with({ onAnswer: unauthorized });
const said = (call) => call.catch((err) => {
  if (err instanceof Error) err.message = errorMessage(err);
  throw err;
});

const patient = () => setPatience(PATIENCE_MS);

/**
 * A call that waits PATIENCE_MS for its answer to start, and BODY_MS for the rest of it. The kit's
 * patience covers the whole answer, its body too (`patience: 0` leaves it out here): cut at 8 s
 * whole, a big project or the overview on a slow link never finished, and the app went round a
 * loop of «no connection» while the probe's tiny question was answered at once. The very read
 * that gave up waits twice as long its next time (`key`,
 * its method and path), so a slow server's answer comes in the end, and every other one keeps its
 * 8 s. Cut either way, it is no network to the kit (Offline), as before.
 */
function patiently(key, call) {
  const wait = longer.get(key) || PATIENCE_MS;
  const controller = new AbortController();
  let timer = null;
  let cut = false;
  const cutIn = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      cut = true;
      controller.abort(new DOMException('timeout', 'TimeoutError'));
    }, ms);
  };
  cutIn(wait);
  return call({
    patience: 0,
    signal: controller.signal,
    // It has started: what is left of it gets its own time.
    onAnswer: (res) => {
      cutIn(BODY_MS);
      unauthorized(res);
    },
  }).then((data) => {
    longer.delete(key);
    return data;
  }, (err) => {
    if (!(err instanceof Offline)) longer.delete(key);
    else if (cut) longer.set(key, Math.min(wait * 2, PATIENCE_MAX_MS));
    throw err;
  }).finally(() => clearTimeout(timer));
}

function GET(path) {
  patient();
  return said(patiently(`GET ${path}`, (options) => client.get(path, options)));
}
function POST(path, body, options) {
  patient();
  return said(client.post(path, body ?? {}, options));
}
function PATCH(path, body) {
  patient();
  return said(client.patch(path, body));
}
function DELETE(path) {
  patient();
  return said(client.delete(path));
}

/**
 * A change from the queue (sync.js): `key` is its Idempotency-Key, the same every time it is sent,
 * so the server does it once however many times it arrives. It waits as a read does (patiently):
 * its answer may bring the whole project.
 */
export function sendKeyed(method, path, body, key) {
  patient();
  return said(patiently(`${method} ${path}`, (options) => client.write(method, path, body ?? undefined, { ...options, key })));
}

/** Whether the server can be reached: a light read, any answer will do (sync.js). */
export function ping() {
  patient();
  return client.get('/version');
}

export const API = {
  // The session and the account. Signing in, Settings and the notices on
  // this device are the suite's web kit, which calls its own routes.
  config: () => GET('/api/auth/config'),
  // Who the session is: { user }, a light question (fresh.js, before sending what waits).
  me: () => GET('/api/auth/me'),
  bootstrap: () => GET('/api/bootstrap'),
  updateProfile: (changes) => PATCH('/api/me', changes),
  // Whether this installation sends notices (Settings shows the section then).
  noticesConfig: () => GET('/api/push/config'),

  // Photos and PDFs of a task (uploading them is uploadFile, below). Deleting one sends it to the
  // project's trash.
  deleteFile: (id) => DELETE(`/api/files/${id}`),
  fileUrl: (id, { download = false } = {}) => at(`/api/files/${id}${download ? '?download=1' : ''}`),

  // projects
  // Making, changing, moving and deleting projects, tasks and their links goes through the queue
  // (sync.js write), which may keep them for the signal: store.js names those routes as it sends.
  // `archived`: those too, which the workspace leaves out (the sidebar's fold, store.js loadArchived).
  projects: ({ archived = false } = {}) => GET(`/api/projects${archived ? '?archived=1' : ''}`),
  // `who`: the id of someone known, or { email } of someone new.
  addMember: (id, who, role) => POST(`/api/projects/${id}/members`,
    { ...(typeof who === 'object' ? who : { user_id: who }), role }),
  removeMember: (id, userId) => DELETE(`/api/projects/${id}/members/${userId}`),
  // Who has it, as the share dialog reads it (suite/share.js): an invitation by email by a negative id.
  members: (id) => GET(`/api/projects/${id}/members`),
  setMemberRole: (id, userId, role) => PATCH(`/api/projects/${id}/members/${userId}`, { role }),
  // Settings › Sharing: what one shares, each project with who has it, and what is shared with one.
  projectSharing: () => GET('/api/project-sharing'),
  // A place in someone else's project offered to one, answered (store.js, offers on the server).
  acceptOffer: (id) => POST(`/api/projects/${id}/accept`),
  declineOffer: (id) => POST(`/api/projects/${id}/decline`),
  // Its public page (server/public-page.js), its owner's: read as it is, never turning it on (url
  // null when off); on (or read, if on) → { url, since, embed }; off.
  readPublic: (id) => GET(`/api/projects/${id}/public`),
  openPublic: (id) => POST(`/api/projects/${id}/public`),
  closePublic: (id) => DELETE(`/api/projects/${id}/public`),
  // Its trash (server/store.js, trash): what was thrown away; anyone who edits brings it back,
  // only its owner destroys it for good.
  trash: (id) => GET(`/api/projects/${id}/trash`),
  emptyTrash: (id) => DELETE(`/api/projects/${id}/trash`),
  // The person's own projects in the trash: a project goes there whole (server/store.js).
  trashedProjects: () => GET('/api/trash/projects'),
  emptyProjectsTrash: () => DELETE('/api/trash/projects'),
  restoreProject: (id) => POST(`/api/trash/projects/${id}/restore`),
  purgeProject: (id) => DELETE(`/api/trash/projects/${id}`),
  restoreTask: (id) => POST(`/api/trash/tasks/${id}/restore`),
  purgeTask: (id) => DELETE(`/api/trash/tasks/${id}`),
  restoreFile: (id) => POST(`/api/trash/files/${id}/restore`),
  purgeFile: (id) => DELETE(`/api/trash/files/${id}`),

  // tasks: a project as reading it gives it (project, tasks and dependencies)
  projectTasks: (id) => GET(`/api/projects/${id}/tasks`),

  stats: (projectId) => GET(`/api/projects/${projectId}/stats`),
  overview: () => GET('/api/overview'),
  // The sidebar's search: { projects, tasks }, as Cronum Work's links show them (server/cards.js).
  search: (text) => GET(`/api/project-search?q=${encodeURIComponent(text)}`),

  // scheduling
  // Without `apply` it only computes: the preview cannot move anything by mistake.
  // A project brought from another app (server/import.js), a piece at a time.
  importProject: (bundle) => POST('/api/import', bundle),

  reschedule: (projectId, apply = false) =>
    POST(`/api/projects/${projectId}/reschedule`, { apply }),

  // the management view
  next: ({ days = 7, mine = false, project = null } = {}) => {
    const q = new URLSearchParams({ days: String(days) });
    if (mine) q.set('mine', '1');
    if (project) q.set('project', String(project));
    return GET(`/api/next?${q}`);
  },
};

/**
 * Uploads a file to a task: its bytes as the body, not JSON (why is in the
 * server's suite/uploads.js). → { files } with the task's list after the upload.
 */
export const uploadFile = (taskId, blob, name) =>
  said(client.upload(`/api/tasks/${taskId}/files?name=${encodeURIComponent(name)}`, blob));
