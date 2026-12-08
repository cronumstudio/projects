import {
  all, get, run,
  normalizeProjectSettings,
} from './db.js';
import {
  requireUser,
} from './auth.js';
import {
  createRouter, readJson, sendJson, str, color, oneOf, bool, dateOrNull, intInRange,
  badRequest, forbidden, notFound,
} from './http-utils.js';
import {
  projectAccess, taskAccess, listProjects, orderProjects, serializeProject, serializeTask, serializeTasks,
  getProjectTasks, projectsOverview, usersOf, createProject, createTask, updateTask, deleteTask,
  reorderTasks, moveTask, shiftTask,
  nextTasks, listDependencies, createDependency, deleteDependency, reschedule,
  validateAssignee, statusColumns, PRIORITIES, STATUSES, ANCHORS, FINISHED,
  visiblePeople, offersFor, acceptOffer, removeMember, claimAddressOffers, handleOf,
  trashOf, trashedTask, restoreTask, purgeTask, emptyTrash, notYours, mayDiscard, ownership,
  trashProject, trashedProjects, restoreProject, purgeProject, emptyProjectsTrash,
} from './store.js';
import {
  ROLES, teamOf, offerByEmail, offerById, setRole, takeOut, withdrawAddressOffer, ownerNamesManagers, sharingOf,
} from './team.js';
import { DEPENDENCY_TYPES } from './schedule.js';
import { projectStats } from './stats.js';
import { cards } from './cards.js';
import { publish } from './events.js';
import { suite } from './platform.js';
import { storeFile, filesOf, trashFile, restoreFile, purgeFiles } from './attachments.js';
import { NOTICE_KINDS, hostSummarizes } from './notices.js';
import { userSerializer } from './suite/prefs.js';
import { publicRoutes } from './public-page.js';
import { importProject } from './import.js';

/**
 * Who shared a project with whom, changed a role, took someone out, deleted or purged a project from
 * the web goes in the audit log, as what an assistant does goes there as mcp.tool:
 * who, which project, the account touched and the role, from where; never a name or an address.
 * Projects keeps its own team (team.js), so it records here what the kit's sharing.js records for
 * the other modules. The public page is the kit's (public-page.js).
 */
const record = (ctx, user, action, targetId, meta = {}) => suite.audit?.record({
  action, actor: user, req: ctx.req, targetType: 'project', targetId, meta: { module: 'projects', ...meta },
});
/** The account a member's path names, or that it is an offer by address (a negative id), never which. */
const whom = (id) => (id < 0 ? { address: true } : { user_id: id });

export const api = createRouter();

export const DEFAULT_PREFS = {
  // The view the app opens with: on a phone "Next" is more useful than the
  // Gantt, so the default is decided in the client.
  default_view: 'auto',   // auto | next | gantt
  gantt_zoom: 'week',     // day | week | month
  // Which notices this person wants on their devices (notices.js): all of them
  // until they say otherwise.
  notices: { assigned: true, unblocked: true, due: true },
};

/**
 * Projects' preferences in the one `users.prefs` (suite-core prefs.js): the
 * suite serves GET and PATCH /api/me with them, keeps the shared keys (lang,
 * lang_seen, tz: the language its notices are written in, the zone of today)
 * and leaves the other modules' keys of the row as they are.
 */
export const PROJECTS_PREFS = {
  defaults: DEFAULT_PREFS,
  normalize: (parsed) => ({
    default_view: ['auto', 'next', 'gantt'].includes(parsed.default_view) ? parsed.default_view : DEFAULT_PREFS.default_view,
    gantt_zoom: ['day', 'week', 'month'].includes(parsed.gantt_zoom) ? parsed.gantt_zoom : DEFAULT_PREFS.gantt_zoom,
    notices: Object.fromEntries(NOTICE_KINDS.map((kind) => [kind, parsed.notices?.[kind] !== false])),
  }),
  // What comes is what changes: sending only one notice must not bring the others back to their defaults.
  merge: (current, changes) => ({
    ...current, ...changes,
    notices: { ...current.notices, ...(changes.notices && typeof changes.notices === 'object' ? changes.notices : {}) },
  }),
};

/**
 * A user as their owner (or the admin) sees them: the suite's account
 * (`publicUser`, with `has_password` always; `auth_provider`; `prefs`) and the
 * colour of their avatar. The hash never goes out. In a host that sends its own
 * daily summary, `day_summary: true`: Settings then says the morning summary of
 * deadlines is there (notices.js hostSummarizes). It comes with the account so
 * the device's copy, and each answer of /api/me, carry it too.
 */
export const serializeUser = userSerializer(suite, {
  prefs: PROJECTS_PREFS,
  fields: (u) => ({ avatar_color: u.avatar_color, ...(hostSummarizes() ? { day_summary: true } : {}) }),
});


/* ---------------------------- authentication ---------------------------- */

/*
 * Signing in and out (/api/auth/config, login in one or two steps, logout,
 * /api/auth/me), where someone is signed in, two-step verification and the
 * admin's routes are the suite's: createApp() in index.js registers them, with
 * serializeUser above for what the browser sees of an account. The errors of
 * those routes are codes (bad_credentials, too_many_attempts…); the browser
 * reads their sentence in the suite's catalog (/i18n/<lang>.json).
 */

/* -------------------------------- start --------------------------------- */

/**
 * Everything the app needs to render itself on opening, in a single call: the
 * session, the people one may see (store.js, visiblePeople), the projects
 * one takes part in and the places in others' one was offered and hasn't
 * answered yet (store.js, offersFor).
 */
api.get('/api/bootstrap', async (ctx) => {
  const user = requireUser(ctx);
  // What was offered to their address before they had an account becomes theirs to answer.
  claimAddressOffers(user.id);
  sendJson(ctx.res, 200, {
    user: serializeUser(user),
    users: visiblePeople(user.id).map(serializePerson),
    projects: listProjects(user.id),
    offers: offersFor(user.id),
  });
});

/* ------------------------------- profile -------------------------------- */

/*
 * The account (GET and PATCH /api/me) is the suite's: createModule() hands it
 * PROJECTS_PREFS and serializeUser. A password sent there is refused
 * (use_me_password): POST /api/me/password is the one way to change it, with
 * the sign-in brake, the identity provider's rules and the audit.
 */

/* -------------------------------- users --------------------------------- */

/**
 * Someone else's account as another person sees it: who they are, never their
 * email, preferences or how they sign in. One's own row is serializeUser's.
 */
const serializePerson = (u) => ({
  id: u.id, username: handleOf(u.username), display_name: u.display_name, avatar_color: u.avatar_color,
});

/*
 * Listing, creating, changing and deleting accounts is the suite's /api/admin/users, with the
 * audit (admin.user.*) and the identity provider's rules (a password only where they are kept here).
 */

/* ---------------------- MCP tokens and connected apps ---------------------- */

/*
 * The MCP tokens (/api/me/tokens) and the apps connected through the built-in OAuth
 * (/api/me/apps) are the suite's, with the audit (token.create, token.revoke,
 * oauth.grant.revoke) and a token's value never kept for an Idempotency-Key.
 */

/* ------------------------------- projects ------------------------------- */

/** A project's states, as the app writes them (and a copy brings them, portable.js). */
export const PROJECT_STATUSES = ['active', 'paused', 'done', 'archived'];

api.get('/api/projects', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, listProjects(user.id, {
    includeArchived: ctx.query.get('archived') === '1',
  }));
});

/**
 * The sidebar's projects in the order this person dragged them to (store.js orderProjects), theirs
 * alone. Before /api/projects/:id: «order» is no project's id.
 */
api.post('/api/projects/order', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 200, { ids: orderProjects(user.id, body.ids) });
});

api.post('/api/projects', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const start = dateOrNull(body.start_date, 'start_date');
  const end = dateOrNull(body.end_date, 'end_date');
  if (start && end && end < start) throw badRequest('end_before_start');

  const project = createProject(user.id, {
    name: str(body.name, { field: 'name', min: 1, max: 120 }),
    description: body.description == null ? null
      : str(body.description, { field: 'description', max: 4000, allowNull: true }),
    color: color(body.color, '#0e7c86'),
    icon: str(body.icon ?? '📁', { field: 'icon', max: 8, min: 1 }),
    status: oneOf(body.status, PROJECT_STATUSES, 'status', 'active'),
    start_date: start,
    end_date: end,
    settings: body.settings,
  });
  sendJson(ctx.res, 201, serializeProject(project, user.id));
});

api.get('/api/projects/:id', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id);
  sendJson(ctx.res, 200, serializeProject(project, user.id, { withTasks: true }));
});

api.patch('/api/projects/:id', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id, { requireManage: true });
  const body = await readJson(ctx.req);

  const sets = [];
  const values = [];
  const set = (column, value) => { sets.push(`${column} = ?`); values.push(value); };

  if (body.name !== undefined) set('name', str(body.name, { field: 'name', min: 1, max: 120 }));
  if (body.description !== undefined) {
    set('description', body.description == null ? null
      : str(body.description, { field: 'description', max: 4000 }));
  }
  if (body.color !== undefined) set('color', color(body.color, project.color));
  if (body.icon !== undefined) set('icon', str(body.icon, { field: 'icon', max: 8, min: 1 }));
  if (body.status !== undefined) {
    const status = oneOf(body.status, PROJECT_STATUSES, 'status', 'active');
    // Finishing or archiving is its owner's: it starts the clock of their plan's retention, which
    // ends deleting the project and everyone's work in it. Bringing one back may be anyone's who manages it.
    if (status !== project.status && FINISHED.includes(status) && project.owner_id !== user.id) {
      throw forbidden('owner_only_close');
    }
    set('status', status);
    // Finishing keeps when; bringing a finished one back needs room in the owner's plan.
    for (const [column, value] of Object.entries(statusColumns(project, status))) set(column, value);
  }
  // The dates are checked as they would end up, before writing anything: a 400 leaves it as it was.
  const start = body.start_date !== undefined ? dateOrNull(body.start_date, 'start_date') : project.start_date;
  const end = body.end_date !== undefined ? dateOrNull(body.end_date, 'end_date') : project.end_date;
  if (start && end && end < start) throw badRequest('end_before_start');
  if (body.start_date !== undefined) set('start_date', start);
  if (body.end_date !== undefined) set('end_date', end);
  if (body.settings !== undefined) {
    // Over what it has: a client that only knows of the board's limits leaves the risk margin as
    // it was, and a copy kept on a device from before the limits leaves the limits as they were.
    const sent = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : {};
    set('settings', JSON.stringify(normalizeProjectSettings({ ...normalizeProjectSettings(project.settings), ...sent })));
  }

  if (sets.length) {
    sets.push("updated_at = datetime('now')");
    values.push(project.id);
    run(`UPDATE projects_projects SET ${sets.join(', ')} WHERE id = ?`, ...values);
  }
  const updated = get('SELECT * FROM projects_projects WHERE id = ?', project.id);
  // In Cronum Work, what it is linked with shows its new name, target date or state (suite-core links.js).
  if (sets.length) suite.links?.changed('project', project.id);
  publish({ type: 'project', projectId: project.id, by: user.id });
  sendJson(ctx.res, 200, serializeProject(updated, user.id));
});

api.delete('/api/projects/:id', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id);
  // Deleting it is only for its owner: it takes the work of the whole team with it.
  if (project.owner_id !== user.id) throw forbidden('owner_only');
  // To the trash (store.js). Those who were in its team hear it, by push and by email, with no
  // copy offered (suite-core ownership.js).
  const team = all('SELECT user_id FROM project_members WHERE project_id = ? AND user_id <> ?', project.id, user.id)
    .map((m) => m.user_id);
  const audience = trashProject(project, user.id);
  publish({ type: 'project', userIds: audience, by: user.id });
  ownership.tellGone({ kind: 'project', name: project.name, icon: project.icon, actorId: user.id, audience: team, tag: `gone-${project.id}` });
  record(ctx, user, 'project.delete', project.id);
  sendJson(ctx.res, 200, { ok: true });
});

/* ------------------------------ public page ------------------------------ */

// A project's public page, its owner's to turn on and off, and what anyone with the link sees of
// it, without a session (public-page.js).
publicRoutes(api);

/* ------------------------------- members -------------------------------- */

/*
 * The team and its offers are team.js': the rules, the brake on invitations and the offers by
 * address, shared with the MCP's share_project. Here, the routes.
 */

/**
 * Who is in the project and what was offered (team.js, teamOf): the suite's share dialog's
 * `load`. Anyone in it may ask; offers not answered yet only show to whoever manages it.
 */
api.get('/api/projects/:id/members', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, teamOf(Number(ctx.params.id), user.id));
});

/**
 * Offers someone a place in the team (store.js, offers): they see the project
 * only once they accept. Someone new by their exact email; someone one already
 * shares a project with, by id. An id one doesn't know answers as one that
 * doesn't exist, so trying numbers serves to discover nobody. The
 * administrator, who sees every account (/api/admin/users), may name any of them,
 * and what they add is an offer too: nobody is put in a project without
 * saying yes.
 *
 * An email answers the same whether it has an account or not —202, the
 * project as the manager sees it, `offered: true`, and the same notices on the
 * live channel—, and the offer waits under the address, which is how the team
 * shows it (GET above) until it is answered: otherwise adding addresses would
 * tell who has an account here, and their name. For someone already in the
 * team (by id or email) it changes their role, and what they accepted stays
 * accepted. New offers count in the brake (team.js): 429 share_limit.
 */
api.post('/api/projects/:id/members', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id, { requireManage: true });
  const body = await readJson(ctx.req);
  const role = oneOf(body.role, ROLES, 'role', 'member');
  if (role === 'manager') ownerNamesManagers(project, user);
  if (body.email != null) {
    offerByEmail(project, user, body.email, role);
    record(ctx, user, 'share.offer', project.id, { address: true, role });
    sendJson(ctx.res, 202, { ...serializeProject(project, user.id), offered: true });
    return;
  }
  const { accepted } = offerById(project, user, body.user_id, role);
  record(ctx, user, 'share.offer', project.id, { user_id: Number(body.user_id), role });
  sendJson(ctx.res, accepted ? 200 : 202, { ...serializeProject(project, user.id), offered: !accepted });
});

/** An id in a member's path: a negative one is an offer by address (team.js). */
const memberId = (raw) => {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id === 0) throw notFound();
  return id;
};

/**
 * A new role for someone in the team or offered a place, or for an offer by address (a negative
 * id) and the account waiting behind it (team.js, setRole). → their row, as GET shows it.
 */
api.patch('/api/projects/:id/members/:userId', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const target = memberId(ctx.params.userId);
  const row = setRole(Number(ctx.params.id), user, target, body.role);
  record(ctx, user, 'share.change', Number(ctx.params.id), { ...whom(target), role: body.role });
  sendJson(ctx.res, 200, row);
});

/**
 * Settings › Sharing (team.js, sharingOf): what this person shares, each project with who has it
 * as the share dialog shows them, and what is shared with them, with the offers waiting. One
 * question for the whole page, asked each time it is drawn and after every change made there:
 * the workspace has the teams, but not the offers by address a manager made.
 */
api.get('/api/project-sharing', async (ctx) => {
  const user = requireUser(ctx);
  // What was offered to their address before they had an account is theirs to answer here too.
  claimAddressOffers(user.id);
  sendJson(ctx.res, 200, sharingOf(user.id));
});

/** Accepts an offer: the project shows up with the rest. */
api.post('/api/projects/:id/accept', async (ctx) => {
  const user = requireUser(ctx);
  const id = Number(ctx.params.id);
  // An account made after a place was offered to its address takes it up without having looked first.
  claimAddressOffers(user.id);
  acceptOffer(id, user.id);
  sendJson(ctx.res, 200, serializeProject(get('SELECT * FROM projects_projects WHERE id = ?', id), user.id));
});

/** Declines an offer: it goes, and nothing of the project stays with the person. */
api.post('/api/projects/:id/decline', async (ctx) => {
  const user = requireUser(ctx);
  const id = Number(ctx.params.id);
  if (!get(`SELECT 1 AS x FROM projects_offers o JOIN projects_projects p ON p.id = o.project_id
    WHERE o.project_id = ? AND o.user_id = ? AND p.deleted_at IS NULL`, id, user.id)) {
    throw notFound('no_pending_invitation');
  }
  removeMember(id, user.id, user.id);
  sendJson(ctx.res, 200, { ok: true });
});

/**
 * Takes someone out of the team. Its owner, anyone; a manager, anyone but the
 * owner and the other managers (ownerNamesManagers); anyone else, only
 * themselves: leaving a project, or declining an offer not answered yet (as
 * Tasks' and Notes' shares). Its owner can't leave their own
 * project: they hand it over by deleting their account, or delete it.
 * A negative id takes back an offer by address (team.js, withdrawAddressOffer).
 */
api.delete('/api/projects/:id/members/:userId', async (ctx) => {
  const user = requireUser(ctx);
  const id = Number(ctx.params.id);
  const target = Number(ctx.params.userId);
  if (Number.isSafeInteger(target) && target < 0) {
    const project = withdrawAddressOffer(id, user, -target);
    record(ctx, user, 'share.remove', project.id, whom(target));
    sendJson(ctx.res, 200, serializeProject(project, user.id));
    return;
  }
  if (target === user.id) {
    const project = get('SELECT * FROM projects_projects WHERE id = ? AND deleted_at IS NULL', id);
    const mine = project && (get('SELECT 1 AS x FROM project_members WHERE project_id = ? AND user_id = ?', id, user.id)
      || get('SELECT 1 AS x FROM projects_offers WHERE project_id = ? AND user_id = ?', id, user.id));
    if (!mine && project?.owner_id !== user.id) throw notFound('project_not_found');
    if (target === project.owner_id) throw badRequest('cannot_remove_owner');
    removeMember(project.id, target, user.id);
    record(ctx, user, 'share.remove', project.id, { user_id: target, self: true });
    // Whoever leaves no longer sees it: they get a plain answer.
    sendJson(ctx.res, 200, { ok: true });
    return;
  }
  const { project } = projectAccess(id, user.id, { requireManage: true });
  takeOut(project, user, target);
  record(ctx, user, 'share.remove', project.id, whom(target));
  // The team its new self.
  sendJson(ctx.res, 200, serializeProject(project, user.id));
});

/* --------------------------- import from another app ----------------------- */

/**
 * A project brought in from another app (import.js), Microsoft Project's XML first: the bundle the
 * browser made of the file, first with `dry_run: true` to say what would happen, then for real. The
 * body is any write's (1 MB at most, 413 `body_too_large`), so the browser sends a big project in
 * pieces with the same project `ref`; at most 2000 tasks and 4000 links a request.
 */
api.post('/api/import', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 200, importProject(user, body, { req: ctx.req }));
});

/* -------------------------------- tasks --------------------------------- */

/** The fields of a task that come from the client, already validated. */
function readTask(body, projectId, { partial = false } = {}) {
  const data = {};
  const has = (field) => (partial ? field in body : body[field] !== undefined);

  if (has('title')) data.title = str(body.title, { field: 'title', min: 1, max: 200 });
  if (has('notes')) {
    data.notes = body.notes == null ? null : str(body.notes, { field: 'notes', max: 8000 });
  }
  if (has('status')) data.status = oneOf(body.status, STATUSES, 'status', 'todo');
  if (has('priority')) data.priority = oneOf(body.priority, PRIORITIES, 'priority', 'none');
  if (has('start_date')) data.start_date = dateOrNull(body.start_date, 'start_date');
  if (has('end_date')) data.end_date = dateOrNull(body.end_date, 'end_date');
  if (has('duration_days')) {
    data.duration_days = intInRange(body.duration_days,
      { field: 'duration_days', min: 1, max: 3650, fallback: null });
  }
  // Which of the three pairs rules. When it isn't said, the dates do.
  if (has('anchor')) data.anchor = oneOf(body.anchor, ANCHORS, 'anchor', 'dates');
  if (has('progress')) {
    data.progress = intInRange(body.progress, { field: 'progress', min: 0, max: 100, fallback: 0 });
  }
  if (has('assignee_id')) data.assignee_id = validateAssignee(projectId, body.assignee_id);
  if (has('is_milestone')) data.is_milestone = bool(body.is_milestone);
  if (has('dates_locked')) data.dates_locked = bool(body.dates_locked);
  if (has('parent_id')) {
    data.parent_id = body.parent_id == null ? null : Number(body.parent_id);
  }
  return data;
}

/**
 * A project as reading it gives it (GET /api/projects/:id/tasks): the project with its figures, its
 * tasks and its dependencies. The changes of a project's tasks (a task's PATCH, a phase's shift,
 * moving a row, reordering, making or taking out a link) answer with it too, so the view that sent
 * them draws from their answer instead of reading it all again, and its head with it: a link made
 * or taken out changes the project's conflicts, and a move its figures.
 * `tasks`: already derived (getProjectTasks), the project's counters come from the same ones.
 */
function projectView(project, userId, tasks = getProjectTasks(project.id)) {
  return {
    project: serializeProject(project, userId, { tasks }),
    tasks: serializeTasks(tasks),
    dependencies: listDependencies(project.id),
  };
}

/** The project's row as it is now: a change of its tasks touches it (updated_at). */
const projectRow = (id) => get('SELECT * FROM projects_projects WHERE id = ?', id);

api.get('/api/projects/:id/tasks', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id);
  sendJson(ctx.res, 200, projectView(project, user.id));
});

api.post('/api/projects/:id/tasks', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id, { requireEdit: true });
  const body = await readJson(ctx.req);
  const data = readTask(body, project.id);
  if (!data.title) throw badRequest('field_required', { field: 'title' });
  if (data.start_date && data.end_date && data.end_date < data.start_date) {
    throw badRequest('end_before_start');
  }
  const created = createTask(project.id, user.id, data);
  sendJson(ctx.res, 201, serializeTask(
    getProjectTasks(project.id).find((t) => t.id === created.id),
  ));
});

api.patch('/api/tasks/:id', async (ctx) => {
  const user = requireUser(ctx);
  const { task, project } = taskAccess(Number(ctx.params.id), user.id, { requireEdit: true });
  const body = await readJson(ctx.req);
  const changes = readTask(body, project.id, { partial: true });

  const start = 'start_date' in changes ? changes.start_date : task.start_date;
  const end = 'end_date' in changes ? changes.end_date : task.end_date;
  if (start && end && end < start) throw badRequest('end_before_start');

  updateTask(task.id, user.id, changes);
  // The task as it always was, and after it, added, the project as reading it would give it now:
  // a change of dates moves its phases, the critical path and the project's figures, and the
  // chart that dropped a bar draws from this instead of reading the whole project again.
  const tasks = getProjectTasks(project.id);
  sendJson(ctx.res, 200, {
    ...serializeTask(tasks.find((t) => t.id === task.id)),
    ...projectView(projectRow(project.id), user.id, tasks),
  });
});

/**
 * Throws a task, with its parts, into the project's trash (store.js): whoever isn't its owner,
 * only what they created all of (403 not_yours otherwise). The answer is the same as when this
 * was final, so a page from before keeps working.
 */
api.delete('/api/tasks/:id', async (ctx) => {
  const user = requireUser(ctx);
  const { task } = taskAccess(Number(ctx.params.id), user.id, { requireEdit: true });
  deleteTask(task.id, user.id);
  sendJson(ctx.res, 200, { ok: true, deleted: task.id, trashed: true });
});

/**
 * Takes a task to another place in the tree at once: it changes phase and
 * position among its siblings. That is what dragging it needs, where both
 * things happen in the same gesture, and doing them in two calls would leave
 * an instant with the task in the wrong place.
 */
api.post('/api/tasks/:id/move', async (ctx) => {
  const user = requireUser(ctx);
  const { task, project } = taskAccess(Number(ctx.params.id), user.id, { requireEdit: true });
  const body = await readJson(ctx.req);
  moveTask(task.id, user.id, {
    parent_id: body.parent_id == null ? null : Number(body.parent_id),
    before_id: body.before_id == null ? null : Number(body.before_id),
  });
  // `tasks` as always, and the project and its dependencies too: the phases it left and joined
  // change their dates and progress, and the list draws from this instead of reading it again.
  sendJson(ctx.res, 200, projectView(projectRow(project.id), user.id));
});

/**
 * Shifts a task and its whole breakdown a few days. That is what dragging a
 * phase across the chart needs: its dates come from its parts, so moving it is
 * moving the block, not writing other dates over it.
 */
api.post('/api/tasks/:id/shift', async (ctx) => {
  const user = requireUser(ctx);
  const { task, project } = taskAccess(Number(ctx.params.id), user.id, { requireEdit: true });
  const body = await readJson(ctx.req);
  shiftTask(task.id, user.id, Number(body.days));
  // `tasks` as always, and now the project and its dependencies too (what reading it gives): a
  // shift changes the project's figures and the critical path as well, and the chart draws from
  // this instead of reading it again.
  sendJson(ctx.res, 200, projectView(projectRow(project.id), user.id));
});

api.post('/api/projects/:id/reorder', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id, { requireEdit: true });
  const body = await readJson(ctx.req);
  if (!Array.isArray(body.ids)) throw badRequest('field_required', { field: 'ids' });
  reorderTasks(project.id, body.parent_id == null ? null : Number(body.parent_id), body.ids);
  // As a move: `tasks`, and the project with its dependencies, what reading it would give.
  sendJson(ctx.res, 200, projectView(projectRow(project.id), user.id));
});

/*
 * The live channel (GET /api/events) is the suite's: modules.live in
 * suite.config.js, and events.js publishes what changed.
 */

/* ------------------------------ dashboard ------------------------------- */

api.get('/api/projects/:id/stats', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id);
  const tasks = getProjectTasks(project.id);
  sendJson(ctx.res, 200, projectStats(tasks, project, usersOf(tasks)));
});

/* ----------------------------- dependencies ----------------------------- */

api.get('/api/projects/:id/dependencies', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id);
  sendJson(ctx.res, 200, listDependencies(project.id));
});

api.post('/api/projects/:id/dependencies', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id, { requireEdit: true });
  const body = await readJson(ctx.req);
  const dependency = createDependency(project.id, {
    predecessor_id: body.predecessor_id,
    successor_id: body.successor_id,
    type: oneOf(body.type, DEPENDENCY_TYPES, 'type', 'FS'),
    lag_days: intInRange(body.lag_days, { field: 'lag_days', min: -365, max: 365, fallback: 0 }),
  });
  // The link, and the project as reading it gives it (its tasks and dependencies as always): a link
  // may leave a conflict, or a slip, which the project's head counts.
  sendJson(ctx.res, 201, { dependency, ...projectView(projectRow(project.id), user.id) });
});

api.delete('/api/projects/:id/dependencies/:depId', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id, { requireEdit: true });
  deleteDependency(Number(ctx.params.depId), project.id);
  // The same: taking a link out may end the conflict the head counted.
  sendJson(ctx.res, 200, { ok: true, ...projectView(projectRow(project.id), user.id) });
});

/**
 * Rescheduling. By default it only computes: `apply` has to be asked for on
 * purpose for it to move anything, so that the preview can't touch anything
 * by accident.
 */
api.post('/api/projects/:id/reschedule', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const apply = bool(body.apply);
  const { project } = projectAccess(Number(ctx.params.id), user.id,
    apply ? { requireEdit: true } : {});
  const changes = reschedule(project.id, user.id, { apply });
  const tasks = apply ? getProjectTasks(project.id) : null;
  sendJson(ctx.res, 200, {
    applied: apply,
    changes,
    ...(apply ? {
      project: serializeProject(get('SELECT * FROM projects_projects WHERE id = ?', project.id), user.id, { tasks }),
      tasks: serializeTasks(tasks),
    } : {}),
  });
});

/**
 * Every project with its tasks, for the overview.
 *
 * It goes in a single call on purpose: asking for each project apart would
 * make the chart render in fits and starts, and the common date range can't
 * be computed until all of them are there.
 */
api.get('/api/overview', async (ctx) => {
  const user = requireUser(ctx);
  // Everything read once for every project, each one derived once (store.js).
  sendJson(ctx.res, 200, { projects: projectsOverview(user.id) });
});

/* -------------------------------- search -------------------------------- */

/**
 * The sidebar's search: the projects whose name has the text and the tasks
 * whose title has it, among the ones this person sees (archived projects stay
 * out, as from the sidebar), as Cronum Work's links show them (cards.js): each
 * with the address that opens it (`?project=3&task=41`). Nothing typed finds
 * nothing.
 */
api.get('/api/project-search', async (ctx) => {
  const user = requireUser(ctx);
  const text = String(ctx.query.get('q') || '').trim().slice(0, 200);
  sendJson(ctx.res, 200, text
    ? { projects: cards.project.search(user, text), tasks: cards.task.search(user, text) }
    : { projects: [], tasks: [] });
});

/* -------------------------------- files --------------------------------- */

/**
 * Upload a photo or a PDF to a task. The file travels as the raw body and its
 * name in the query:
 *
 *   POST /api/tasks/12/files?name=plan.pdf
 *
 * No multipart/form-data, on purpose: why is in suite/uploads.js.
 */
api.post('/api/tasks/:id/files', async (ctx) => {
  const user = requireUser(ctx);
  let task;
  try {
    let project;
    ({ task, project } = taskAccess(Number(ctx.params.id), user.id, { requireEdit: true }));
    // Files in tasks are the project owner's plan's (attachments), as in Tasks and Notes.
    suite.entitlements.require(get('SELECT * FROM users WHERE id = ?', project.owner_id), 'attachments');
  } catch (err) {
    ctx.req.resume();               // swallow the body to be able to answer
    throw err;
  }
  await storeFile(ctx.req, { taskId: task.id, userId: user.id, name: ctx.query.get('name') });
  publish({ type: 'change', projectId: task.project_id, by: user.id });
  sendJson(ctx.res, 201, { files: filesOf(task.id) });
});

/**
 * A file, for whoever can see the project of its task (a 404 for anyone else,
 * as with the project itself). The suite serves it: the type we say, nosniff,
 * always revalidated, and a read that fails cuts the download, not the server.
 */
api.get('/api/files/:id', async (ctx) => {
  const user = requireUser(ctx);
  const file = get('SELECT * FROM projects_task_files WHERE id = ?', Number(ctx.params.id));
  if (!file) throw notFound('file_not_found');
  // One in the trash too, for whoever can see the project: the trash shows it before deciding.
  const task = get('SELECT project_id FROM projects_tasks WHERE id = ?', file.task_id);
  if (!task) throw notFound('file_not_found');
  projectAccess(task.project_id, user.id);
  suite.uploads.serve(ctx.req, ctx.res, file, { download: ctx.query.get('download') === '1' });
});

/**
 * Throws a file into the project's trash: whoever isn't the project's owner, only one they
 * uploaded (403 not_yours otherwise). It stays on disk until it is destroyed for good.
 */
api.delete('/api/files/:id', async (ctx) => {
  const user = requireUser(ctx);
  const file = get('SELECT * FROM projects_task_files WHERE id = ? AND deleted_at IS NULL', Number(ctx.params.id));
  if (!file) throw notFound('file_not_found');
  const { task, project } = taskAccess(file.task_id, user.id, { requireEdit: true });
  if (!mayDiscard(project, user.id, [file.user_id])) throw notYours(project);
  trashFile(file, user.id);
  publish({ type: 'change', projectId: task.project_id, by: user.id });
  sendJson(ctx.res, 200, { files: filesOf(task.id) });
});

/* -------------------------------- trash --------------------------------- */

/*
 * A project's trash (store.js): what was thrown away, by whom and when. Whoever can see the
 * project sees it; whoever can edit it brings things back; only its owner destroys them for
 * good, one by one or emptying it, and their plan says how long it keeps them (retention.days).
 */

api.get('/api/projects/:id/trash', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id);
  sendJson(ctx.res, 200, trashOf(project, user.id));
});

api.delete('/api/projects/:id/trash', async (ctx) => {
  const user = requireUser(ctx);
  const { project } = projectAccess(Number(ctx.params.id), user.id, { requireEdit: true });
  sendJson(ctx.res, 200, emptyTrash(project, user.id));
});

/** The person's own projects in the trash, and emptying them: each project's trash is its own (above). */
api.get('/api/trash/projects', async (ctx) => {
  sendJson(ctx.res, 200, trashedProjects(requireUser(ctx)));
});

api.delete('/api/trash/projects', async (ctx) => {
  const user = requireUser(ctx);
  const emptied = emptyProjectsTrash(user.id);
  suite.audit?.record({ action: 'trash.empty', actor: user, req: ctx.req, meta: { module: 'projects' } });
  sendJson(ctx.res, 200, emptied);
});

api.post('/api/trash/projects/:id/restore', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, serializeProject(restoreProject(Number(ctx.params.id), user.id), user.id));
});

api.delete('/api/trash/projects/:id', async (ctx) => {
  const user = requireUser(ctx);
  const id = Number(ctx.params.id);
  const purged = purgeProject(id, user.id);
  record(ctx, user, 'project.purge', id);
  sendJson(ctx.res, 200, purged);
});

/** Something in the trash (its row, or none) and its project, for whoever may `need` it there; a 404 otherwise. */
function inTrash(row, user, need = {}) {
  if (!row) throw notFound('not_in_trash');
  const { project } = projectAccess(row.project_id, user.id, need);
  return { row, project };
}

/** A file in the trash, with its task's project. (A task in the trash is store.js' trashedTask.) */
const trashedFile = (id) => get(`SELECT f.*, t.project_id FROM projects_task_files f JOIN projects_tasks t ON t.id = f.task_id
  WHERE f.id = ? AND f.deleted_at IS NOT NULL`, id);

api.post('/api/trash/tasks/:id/restore', async (ctx) => {
  const user = requireUser(ctx);
  const { row, project } = inTrash(trashedTask(Number(ctx.params.id)), user, { requireEdit: true });
  const { dropped } = restoreTask(row.id, user.id);
  sendJson(ctx.res, 200, { ok: true, id: row.id, title: row.title, dropped, ...projectView(projectRow(project.id), user.id) });
});

api.delete('/api/trash/tasks/:id', async (ctx) => {
  const user = requireUser(ctx);
  const { row } = inTrash(trashedTask(Number(ctx.params.id)), user, { requireEdit: true });
  sendJson(ctx.res, 200, { purged: true, ...purgeTask(row.id, user.id) });
});

api.post('/api/trash/files/:id/restore', async (ctx) => {
  const user = requireUser(ctx);
  const { row } = inTrash(trashedFile(Number(ctx.params.id)), user, { requireEdit: true });
  // Back to its task, which has to be there: a file of a task in the trash comes back with it.
  taskAccess(row.task_id, user.id, { requireEdit: true });
  restoreFile(row);
  publish({ type: 'change', projectId: row.project_id, by: user.id });
  sendJson(ctx.res, 200, { ok: true, id: row.id, name: row.name, files: filesOf(row.task_id) });
});

api.delete('/api/trash/files/:id', async (ctx) => {
  const user = requireUser(ctx);
  const { row, project } = inTrash(trashedFile(Number(ctx.params.id)), user, { requireEdit: true });
  if (project.owner_id !== user.id) throw notYours(project);
  purgeFiles([row]);
  publish({ type: 'change', projectId: row.project_id, by: user.id });
  sendJson(ctx.res, 200, { purged: true, id: row.id, name: row.name });
});

/* --------------------------------- Next --------------------------------- */

api.get('/api/next', async (ctx) => {
  const user = requireUser(ctx);
  const query = ctx.query;
  const days = intInRange(query.get('days'), { field: 'days', min: 1, max: 365, fallback: 7 });
  const mine = query.get('mine') === '1';
  const project = query.get('project');
  if (project) projectAccess(Number(project), user.id);   // 404 if they can't see it
  sendJson(ctx.res, 200, {
    days,
    groups: nextTasks(user.id, {
      days,
      assigneeId: mine ? user.id : null,
      projectId: project ? Number(project) : null,
    }),
  });
});
