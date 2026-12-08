/**
 * What Projects' data is, for copies of an account or of the whole install
 * (suite/portability.js): Settings → "Your data", the admin's copy of
 * everything at /admin, and `node scripts/data.js`.
 *
 * Tables go in the order their rows are created on import; each reference
 * says which table (or account) it points at, and the suite translates them
 * all to the new ids. A task's parent is set once every task exists, so the
 * tree of phases comes out whole whatever order its rows had.
 *
 * A person's copy takes the projects they own with everything in them —the
 * tasks others added, dependencies, attachments— and their own membership;
 * the other members stay (they aren't in the copy), counted. The whole
 * install's copy keeps every membership, since everyone comes along. The log
 * of notices already sent (notice_log) doesn't travel: it only stops a
 * summary from going twice on the same day.
 *
 * The places offered by address (projects_address_offers, team.js) travel in
 * the whole install's copy, as the teams do, with who offered them. Someone's own copy carries
 * the ones of their projects, but its
 * import brings none (`after`): a copy is a file anyone can write, and
 * thousands of offers would go round the brake an invitation has (as Tasks).
 *
 * The places offered to an account and not answered yet (projects_offers,
 * store.js) are not declared, so they travel in no copy and no copy counts
 * them: a copy counts the rows it leaves out, and an offer to someone found by
 * their email, counted in the copy of whoever made it, would tell them that
 * the address has an account. The ones behind an address come back by
 * themselves after a whole install's copy: the address's offer travels, and
 * the account claims it again the next time it opens the app
 * (claimAddressOffers). One made by picking a known person is lost, and asked
 * again; a team, which did say yes, travels.
 */
import { DEFAULT_PROJECT_SETTINGS, all, get, run, inChunks } from './db.js';
import {
  activeProjectsOf, handOverSharedProjects, passingOn, STATUSES, PRIORITIES,
  MAX_TASKS_PER_PROJECT, MAX_TASKS_PER_ACCOUNT, tasksOwnedBy, tooManyTasks,
} from './store.js';
import { PROJECTS_PREFS, PROJECT_STATUSES } from './api.js';
import { MAX_PER_TASK } from './attachments.js';
import { badRequest } from './http-utils.js';
import { isCalendarDate } from './dates.js';
import { DEPENDENCY_TYPES } from './schedule.js';

/** The levels a project's tree has at most (validateParent, store.js). */
const MAX_LEVELS = 3;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const oneOf = (values) => new RegExp(`^(?:${values.join('|')})$`);
/**
 * What the app's screens and its assistant's tools accept (api.js readTask and the project's
 * routes, mcp-tools.js MAX), so a copy can't bring more: a copy is a file anyone can write, and a
 * title of a hundred thousand characters travelled in every list, every offer by email and every
 * notice. Longer text is cut there; a colour, a state or a priority that isn't one of the app's is
 * left out, and the column's default takes its place.
 */
const PROJECT_LIMITS = { name: 120, description: 4000, icon: 8, color: /^#[0-9a-fA-F]{6}$/, status: oneOf(PROJECT_STATUSES) };
const TASK_LIMITS = { title: 200, notes: 8000, status: oneOf(STATUSES), priority: oneOf(PRIORITIES) };

/** A number within [min, max], or `fallback` when it isn't one. */
function within(value, min, max, fallback) {
  if (value == null || value === '') return fallback;
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** A date the app can draw, or none. */
const day = (value) => (value == null || isCalendarDate(value) ? value ?? null : null);

/**
 * A task as the web app would have let it be written (api.js readTask): a copy is a file anyone
 * can edit, and one impossible date or a duration of a million years left its project unreadable.
 */
const cleanTask = (row) => ({
  ...row,
  start_date: day(row.start_date),
  end_date: day(row.end_date),
  duration_days: row.duration_days == null ? null : within(row.duration_days, 1, 3650, null),
  progress: within(row.progress, 0, 100, 0),
});

/** A dependency as createDependency lets it be (store.js): a known type and a lag of a year at most. */
const cleanDependency = (row) => ({
  ...row,
  type: DEPENDENCY_TYPES.includes(row.type) ? row.type : 'FS',
  lag_days: within(row.lag_days, -365, 365, 0),
});

/** A project's settings as they were, when they are a JSON object; the defaults when they can't be read. */
function keepSettings(text) {
  try {
    if (isObject(JSON.parse(text))) return text;
  } catch { /* not JSON */ }
  return JSON.stringify(DEFAULT_PROJECT_SETTINGS);
}

/**
 * Refuses a copy that would leave more tasks than the import ceilings (store.js): 120,000 rows
 * fit in a zip of 0.34 MB.
 */
function checkTaskCeilings(userId, newest, count) {
  const crowded = get(
    `SELECT 1 AS x FROM projects_tasks WHERE project_id IN (${newest}) GROUP BY project_id HAVING COUNT(*) > ? LIMIT 1`,
    userId, count, MAX_TASKS_PER_PROJECT,
  );
  if (crowded || tasksOwnedBy(userId) > MAX_TASKS_PER_ACCOUNT) throw tooManyTasks();
}

/**
 * A tree of tasks as the web app would have let it be written (validateParent, store.js): a
 * parent in the same project, no loops and three levels at most. A copy is a file anyone can
 * edit, and a task hanging from itself left the server walking in circles. Going up from each
 * task, the link that breaks the rule is cut, so whatever hung from it stays with it, and the
 * task goes to the top of its project: nothing is lost.
 */
function settleParents(tasks) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    const levels = [task];
    for (let here = task; here.parent_id != null; here = byId.get(here.parent_id)) {
      const parent = byId.get(here.parent_id);
      if (parent?.project_id !== here.project_id || levels.includes(parent) || levels.length === MAX_LEVELS) {
        here.parent_id = null;
        run('UPDATE projects_tasks SET parent_id = NULL WHERE id = ?', here.id);
        break;
      }
      levels.push(parent);
    }
  }
}

export const PROJECTS_DATA = {
  tables: {
    // Called projects, tasks and task_files until 0.31.0: copies made before keep coming in.
    projects_projects: {
      was: ['projects'],
      refs: { owner_id: 'users', deleted_by: 'users' },
      limits: PROJECT_LIMITS,
      // Its public page's link is a key, not data: no copy carries it (the suite's rule), so an
      // import is never a second door to the same page. Turned on again, it is a new link.
      clean: (row) => ({
        ...row, settings: keepSettings(row.settings), start_date: day(row.start_date), end_date: day(row.end_date),
      }),
    },
    project_members: { refs: { project_id: 'projects_projects', user_id: 'users' } },
    // The order each person gave the sidebar's projects (0.128.0), theirs: it travels with them.
    projects_sidebar_order: { refs: { user_id: 'users', project_id: 'projects_projects' } },
    // A place offered by email, waiting under the address it went to (team.js), with who
    // offered it: only they see the address whole (the rest, masked).
    projects_address_offers: {
      refs: { project_id: 'projects_projects', invited_by: 'users' },
      limits: { email: 200, role: /^(?:manager|member|viewer)$/ },
    },
    projects_tasks: {
      was: ['tasks'],
      refs: {
        project_id: 'projects_projects', parent_id: 'projects_tasks', assignee_id: 'users', created_by: 'users', updated_by: 'users',
        // Who finished it (0.114.0), for «Done today».
        completed_by: 'users',
        // What is in the trash travels in the copy as it is: who threw it away, and with what.
        deleted_by: 'users', trash_root: 'projects_tasks',
      },
      limits: TASK_LIMITS,
      clean: cleanTask,
    },
    dependencies: {
      refs: { project_id: 'projects_projects', predecessor_id: 'projects_tasks', successor_id: 'projects_tasks' },
      clean: cleanDependency,
    },
    // What an import from another app brought in, by its id in the file (migration 18, import.js):
    // it travels, so the same file brought into the copy's account doesn't make its tasks twice.
    // What it points at and didn't come arrives empty, and the import takes that row as never seen.
    projects_import_refs: {
      refs: { user_id: 'users', project_id: 'projects_projects', task_id: 'projects_tasks' },
      limits: { source: 32, file_ref: 64, ref: 64, import_id: 64 },
    },
    projects_task_files: {
      was: ['task_files'],
      refs: { task_id: 'projects_tasks', user_id: 'users', deleted_by: 'users' },
      file: { path: 'path', folder: 'user_id' },
    },
  },
  /**
   * Someone's own import can't take them past the active projects their plan allows, nor past
   * the storage it allows with the copy's files counted (the suite checks both, with the rows
   * already in, before anything is committed).
   */
  planLimit: { feature: 'projects.max', count: activeProjectsOf },
  /** Nor past the ceilings of tasks, and what it brings has to be a tree the app could have made. */
  check({ user, counts }) {
    // The projects this import has just made are the newest of whoever brought it.
    const newest = 'SELECT id FROM projects_projects WHERE owner_id = ? ORDER BY id DESC LIMIT ?';
    const count = counts.projects_projects ?? 0;
    checkTaskCeilings(user.id, newest, count);
    // Nor with more files on a task than one can upload to it.
    if (count && get(`SELECT f.task_id FROM projects_task_files f JOIN projects_tasks t ON t.id = f.task_id
      WHERE t.project_id IN (${newest}) AND f.deleted_at IS NULL GROUP BY f.task_id HAVING COUNT(*) > ? LIMIT 1`,
    user.id, count, MAX_PER_TASK)) throw badRequest('too_many_files', { max: MAX_PER_TASK });
    settleParents(all(`SELECT id, parent_id, project_id FROM projects_tasks WHERE project_id IN (${newest})`, user.id, count));
  },
  /**
   * Every row in, before it is committed. Someone's own copy brings no offers by address: the
   * teams don't travel in it, and a copy is a file anyone can write, so thousands of offers went
   * round the brake an invitation has (team.js) to every account with those addresses. Only the
   * whole install's copy keeps them, as it keeps the teams.
   */
  after({ rows, mode }) {
    if (mode !== 'account') return;
    const offers = rows('projects_address_offers');
    inChunks(offers, (marks, chunk) => {
      run(`DELETE FROM projects_address_offers WHERE id IN (${marks})`, ...chunk);
    });
  },
  /** Before someone erases or replaces their data (Settings → Your data): their shared projects pass to their teams. */
  handOver: handOverSharedProjects,
  /** What that would pass on, by name, for the question before "replace". */
  shared: passingOn,
  users: {
    columns: ['avatar_color'],
    // Projects' keys of the one users.prefs (a view, a zoom, which notices; api.js): no ids among
    // them, so the copy's travel as they are, and the rest of the row stays as the account has it.
    prefs: PROJECTS_PREFS,
  },
};
