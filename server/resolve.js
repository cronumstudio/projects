/**
 * Tolerant resolution of names, for the MCP server.
 *
 * Whoever talks to Claude doesn't say "project 7", they say "the renovation".
 * Here that is turned into an id, and when there is more than one reasonable
 * candidate none is picked at random: the options go back so that it asks.
 *
 * The scoring, the folding of names in any alphabet and the dates in four
 * languages are suite-core's (resolve.js, dates.js), the same in every module
 * of Cronum Work; what is Projects' own is here: its filler words, what a
 * bare number that names nothing says, and how projects, tasks and people
 * are found.
 */
import { all, get } from './db.js';
import { visibleProjectIds, getProjectTasks, projectTasksMany, handleOf } from './store.js';
import {
  ResolveError, numberRef, byNumber, stopwords, matchByName as suiteMatchByName,
} from './suite/resolve.js';
import { parseNaturalDate } from './suite/dates.js';
import { todayStr } from './dates.js';

export { ResolveError };

/**
 * The suite's filler words plus the words for project, task and phase, in
 * Spanish, English, French and German ("the project of the renovation" →
 * "renovation"). nameKey() has already lowercased them and stripped the
 * accents, so "tâche" is "tache".
 */
const STOPWORDS = stopwords(
  'proyecto', 'proyectos', 'tarea', 'tareas', 'fase', 'fases',
  'project', 'projects', 'task', 'tasks', 'phase', 'phases',
  'projet', 'projets', 'tache', 'taches',
  'projekt', 'projekte', 'aufgabe', 'aufgaben', 'phasen',
);

/**
 * The item a bare number names: the one with that id, else the only one whose
 * whole name is that number. Never one with the number somewhere in its name:
 * "#59" found the "5" of "5. Web" and of "in 5 languages", and a number that
 * matched a single title linked the wrong task without a word.
 * @throws {ResolveError} when there is none, with the items and their #id
 */
function matchByNumber(items, number, { label, getName, where = '' }) {
  const found = byNumber(items, number, getName);
  if (found) return found;
  throw new ResolveError(`Can't find ${label} #${number}${where}. A bare number is the #id the tools show, `
    + 'never part of a name: use one of these, or the name.',
  items.map((i) => `${getName(i)} (#${i.id})`));
}

/**
 * The best match for `ref` among `items`. A bare number ("#59", "59") is an
 * id and nothing else (matchByNumber); a name is matched approximately.
 * `strict`, for the tools that write: only a clear match counts, and any tie
 * is asked about (suite-core resolve.js).
 * @throws {ResolveError} when there is none, a tie between several, or (strict) none is clear
 */
export function matchByName(items, ref, { label = 'item', getName = (i) => i.name, strict = false } = {}) {
  const number = numberRef(ref);
  if (number != null) return matchByNumber(items, number, { label, getName });
  return suiteMatchByName(items, ref, { label, getName, strict, stopwords: STOPWORDS });
}

/* ------------------------------ of the domain ----------------------------- */

/** A project this person can see, by id or by approximate name. */
export function resolveProject(userId, ref, { requireEdit = false, strict = requireEdit } = {}) {
  const ids = visibleProjectIds(userId);
  if (!ids.length) {
    throw new ResolveError('The user is not in any project yet. '
      + 'Create one with create_project.');
  }
  const marks = ids.map(() => '?').join(',');
  const projects = all(
    `SELECT * FROM projects_projects WHERE id IN (${marks}) ORDER BY sort_order, id`, ...ids,
  );
  const project = matchByName(projects, ref, { label: 'the project', strict });

  if (requireEdit) {
    const role = project.owner_id === userId
      ? 'owner'
      : get('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?',
        project.id, userId)?.role;
    if (role === 'viewer') {
      throw new ResolveError(`The user only has read permission on "${project.name}".`);
    }
  }
  return project;
}

/**
 * A task by id or by approximate title. When the project isn't said, it is
 * searched in all the visible ones. Those still open win over those already
 * finished: whoever asks about "the plumbing" almost never means the one that
 * is done. `strict` for the tools that write (see matchByName).
 */
export function resolveTaskRef(userId, ref, { projectRef = null, openOnly = false, strict = false } = {}) {
  const ids = projectRef ? [resolveProject(userId, projectRef, { strict }).id] : visibleProjectIds(userId);
  if (!ids.length) throw new ResolveError('There are no projects to search in.');

  // A number names one task, open or finished, and is never looked for in the titles: the
  // one with that id is read straight away, and only its project is derived. Anything else
  // (no such task here, a title that is the number) goes the long way, for its answer.
  const number = numberRef(ref);
  // Its id as the tools show it: "059" is no id ("#59" is), and is left to the long way.
  const named = number == null || String(Number(number)) !== number ? null : get(
    `SELECT id, project_id FROM projects_tasks WHERE id = ? AND deleted_at IS NULL AND project_id IN (${ids.map(() => '?').join(',')})`,
    Number(number), ...ids,
  );
  if (named) {
    const project = get('SELECT * FROM projects_projects WHERE id = ?', named.project_id);
    return { ...getProjectTasks(project.id).find((t) => t.id === named.id), project };
  }

  const rows = new Map(all(`SELECT * FROM projects_projects WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids)
    .map((p) => [p.id, p]));
  const projects = ids.map((id) => rows.get(id)).filter(Boolean);
  // Every project read at once (store.js), each one derived once.
  const derived = projectTasksMany(projects);
  const tasks = [];
  for (const p of projects) {
    const list = derived.get(p.id);
    // One whose schedule can't be read is not searched, rather than no project at all.
    if (list instanceof Error) {
      console.error(`[projects] project ${p.id} left out of a search: ${list.message}`);
      continue;
    }
    for (const t of list) tasks.push({ ...t, project: p });
  }
  if (!tasks.length) throw new ResolveError('There are no tasks to search in.');

  if (number != null) {
    return matchByNumber(tasks, number, {
      label: 'the task', getName: (t) => t.title, where: projectRef ? ` in "${projects[0].name}"` : '',
    });
  }

  const open = tasks.filter((t) => t.status !== 'done');
  if (open.length) {
    try {
      return matchByName(open, ref, { label: 'the task', getName: (t) => t.title, strict });
    } catch (err) {
      // If the problem is that several open ones tie, searching again with the
      // finished ones in is no use: it asks.
      if (err instanceof ResolveError && err.options?.length > 1) throw err;
      if (openOnly) throw err;
    }
  }
  return matchByName(tasks, ref, { label: 'the task', getName: (t) => t.title, strict });
}

/**
 * A person of a project's team —its owner or a member who accepted—, by
 * username or display name. Only them: what doesn't match lists the team, never the rest of the
 * accounts, who in Cronum Work are strangers (store.js, visiblePeople).
 * With WorkOS that list says them by their names only, as everything else (store.js handleOf); a
 * username given whole still names its person, read here and never said back, as in Tasks.
 */
export function resolvePerson(ref, projectId) {
  const users = all(
    `SELECT * FROM users WHERE id = (SELECT owner_id FROM projects_projects WHERE id = ?)
       OR id IN (SELECT user_id FROM project_members WHERE project_id = ?)
     ORDER BY display_name`,
    projectId, projectId,
  );
  const needle = String(ref ?? '').trim().toLowerCase();
  const byUsername = users.find((u) => !handleOf(u.username) && u.username.toLowerCase() === needle);
  if (byUsername) return byUsername;
  return matchByName(users, ref, {
    label: "that person among those the project is shared with",
    getName: (u) => [u.display_name, handleOf(u.username)].filter(Boolean).join(' '),
  });
}

/* --------------------------------- dates ---------------------------------- */

/**
 * Turns a date in natural language into YYYY-MM-DD (suite-core dates.js), in
 * Spanish, English, French and German: today / tomorrow / yesterday, "in 3
 * days", "in 2 weeks", "in 1 month", weekdays ("monday", "next friday", "vie")
 * and day-first dates (24/12, 24.12.2026), counted from the person's today
 * (dates.js todayStr). A day that doesn't exist (31/02, 2026-13-01) or a year
 * the Gantt can't draw is refused, never rolled over.
 */
export const parseDate = (value, { field = 'the date' } = {}) => parseNaturalDate(value, { field, today: todayStr() });
