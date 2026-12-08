/**
 * A project's public page: a link its owner turns on, which shows the project to whoever opens it,
 * without an account and read only (public/shared.html), as Next's projects have it. It shows what
 * the project is for someone looking from outside, a roadmap: its name and look, where it stands
 * (its status, its progress, its target date), and its phases with their tasks, each with its
 * dates, whether it is done, whether it is a milestone, and the progress of a phase by its parts,
 * in the tree the app draws.
 *
 * What it never shows: a task's notes, its files, who it is given to and who made or changed it,
 * the project's description, its team and anything of the owner beyond the name they show, nor
 * anything of another project. The link is a long random token (the page's only key): turned off,
 * it stops working at once; turned on again, it is a new one, so whoever had the old link no
 * longer sees it. Only the project's owner turns it on or off: whoever it is shared with, even to
 * manage it, doesn't, since the link shows the work of the whole team to anyone.
 *
 * A public link is `publish`, which the suite's catalog gives every plan, Free too. Putting the
 * page in another website is `embed`, Pro's: any site may frame it (module.js `embeds`), and the
 * page, framed or asked with `&embed=1`, asks for its data with `?embed=1`, which the server gives
 * only when its owner's plan has `embed`. So neither editing the address nor framing the plain
 * link puts a Free project's page in someone's website. Embedded, it goes without any mark.
 *
 * The mechanics are the suite's (public-page.js): the token, on and off, the plan's `publish` asked
 * again when it is served, an owner whose account is switched off showing nothing, `embed`, and the
 * name the owner shows (never their username). A project handed over loses its page
 * (store.js, through suite-core ownership.handOver).
 *
 *   GET    /api/projects/:id/public     read it, never turning it on   → { url, since, embed } (url null when off)
 *   POST   /api/projects/:id/public     turn it on (or read it, if on) → { url, since, embed }
 *   DELETE /api/projects/:id/public     turn it off                    → { ok: true }
 *   GET    /api/public/:token[?embed=1] the page's data, for anyone   → { project, tasks, today }
 *                                       (embedded, a 403 embed_not_allowed without the owner's `embed`)
 */
import { get, run } from './db.js';
import { forbidden } from './http-utils.js';
import { requireUser } from './auth.js';
import { projectAccess, getProjectTasks, serializeProject, publicUrl, todayStr } from './store.js';
import { publish } from './events.js';
import { suite } from './platform.js';
import { inZoneOf } from './suite/time.js';
import { createPublicPage } from './suite/public-page.js';

/** The suite's mechanics, for a project: the owner's other screens hear it (the head's button); the team has nothing to hear. */
export const page = createPublicPage({
  db: { get, run },
  entitlements: suite.entitlements,
  table: 'projects_projects',
  // Called later, when a page is read, never while store.js is loading.
  publicUrl: (token) => publicUrl(token),
  // In the trash nobody reaches it; restored, the same link works again.
  find: (token) => get('SELECT * FROM projects_projects WHERE public_token = ? AND deleted_at IS NULL', token),
  changed: (project, userId) => publish({ type: 'project', userIds: [userId], by: userId }),
});

/** The project, if this person is its owner: a 404 to whoever can't see it, a 403 to a teammate. */
function ownProject(userId, projectId) {
  const { project } = projectAccess(projectId, userId);
  if (project.owner_id !== userId) throw forbidden('public_owner_only');
  return project;
}

/** Turns the page on, for its owner; on already, the same link. And whether their plan lets them embed it. */
export const openPublic = (userId, projectId) => page.open(userId, ownProject(userId, projectId));

/** Where it stands, for its owner, changing nothing: a dialog opened after it was turned off elsewhere doesn't turn it on again. */
export const readPublic = (userId, projectId) => page.read(userId, ownProject(userId, projectId));

/** Turns it off: the link stops working at once. */
export function closePublic(userId, projectId) {
  page.close(userId, ownProject(userId, projectId));
}

/**
 * A task as the page shows it: what it is and where it stands, never its notes, files or people.
 * `phase` is a task with a breakdown (its dates and progress come from its parts).
 */
const publicTask = (task) => ({
  id: task.id,
  parent_id: task.parent_id ?? null,
  depth: task.depth ?? 0,
  title: task.title,
  done: task.status === 'done',
  start_date: task.start_date ?? null,
  end_date: task.end_date ?? null,
  duration: task.duration ?? null,
  progress: task.progress ?? 0,
  milestone: Boolean(task.is_milestone),
  phase: Boolean(task.has_children),
  state: task.state,
});

/**
 * What the page shows of the project whose token this is; 404 for one nobody has (or turned off).
 * `embed: true` is the page asking from inside another site, which only an owner with `embed`
 * (Pro) gets: anyone else's is a 403. Its dates and states are read where its owner is (prefs.tz):
 * "overdue" is their today's.
 */
export const publicView = (token, { embed = false } = {}) => viewOf(page.serve(token, { embed }));

/** What the page shows of a project the suite found showable (page.serve). */
function viewOf({ row: project, owner, name }) {
  return inZoneOf(owner, () => {
    const tasks = getProjectTasks(project.id);
    // Its progress, task counts and dates as the app works them out (serializeProject), taking
    // only what is the project's, not its team or settings.
    const seen = serializeProject(project, project.owner_id, { tasks, members: [], invitationsOf: () => [] });
    return {
      project: {
        name: project.name,
        icon: project.icon ?? null,
        color: project.color ?? null,
        status: project.status,
        // The name they show, if they set one; never their username (their email's first part).
        owner: name,
        // The dates set for it (the target is its deadline) and the ones its tasks span.
        start_date: project.start_date ?? null,
        end_date: project.end_date ?? null,
        actual_start: seen.actual_start,
        actual_end: seen.actual_end,
        slip: seen.slip,
        progress: seen.progress,
        total: seen.total,
        done_count: seen.done_count,
        overdue_count: seen.overdue_count,
        finished_at: project.finished_at ?? null,
        updated_at: project.updated_at ?? null,
      },
      tasks: tasks.map(publicTask),
      today: todayStr(),
    };
  });
}

export function publicRoutes(api) {
  page.routes(api, { path: '/api/projects/:id/public', user: requireUser, own: ownProject, view: viewOf });
}
