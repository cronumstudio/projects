/**
 * A project brought in from another app (POST /api/import, api.js): Microsoft Project first, whose
 * XML (MSPDI) ProjectLibre, GanttProject, Smartsheet and GanttPRO also write, GanttProject's own
 * .gan file, and a spreadsheet (.xlsx or CSV) with its columns chosen in the page. The browser
 * reads the file and turns it into a bundle (public/js/import/mspdi.js, gan.js, sheet.js), sends it
 * here first to see what would happen (`dry_run: true`) and then for real; a big
 * project in pieces, all with the same `import_id` and the same project `ref`, the dependencies with
 * the last one.
 *
 *   {
 *     source: 'ms-project', import_id: 'b1f…', dry_run: false,
 *     project: { ref, name, description, start_date, end_date },
 *     tasks: [{
 *       ref, parent_ref, title, notes, start_date, end_date, progress, is_milestone, status,
 *       priority, resources: [{ name, email }], people_note,
 *     }],
 *     dependencies: [{ predecessor_ref, successor_ref, type, lag_days }],
 *   }
 *
 * → { dry_run, project: { id, name, created }, tasks: [{ ref, id }], counts, skipped, limits, room }.
 *
 * Tasks come in tree order (a parent before its children) and as the other app had them: their
 * dates are written as they are, both of them, so nothing is left for the scheduler to place, and
 * nothing is rescheduled. A phase's dates come from its children, as for any phase.
 *
 * The bundle's shape is checked strictly, as Tasks' import does: a key it doesn't have, or a value
 * of the wrong type, is the browser's mistake, and a mistake that goes through quietly loses
 * someone's data. Long texts are cut, not refused.
 *
 * What came in is kept by its id in the file (`ref`, the task's UID there) per file (`project.ref`)
 * in projects_import_refs: the same file brought again, or a newer one of the same project, adds
 * only the tasks it didn't bring before, into the project it made, while that one is its owner's and
 * out of the trash; a task seen again is left as it is here, even in the trash. A link comes in when
 * one of its ends is new in this import. One that can't be (a phase at an end, one already there,
 * one that would close a loop) is left out and counted, never the whole import refused for it.
 *
 * Each request is one transaction, with one live notice and one line in the audit log. What the
 * requests bring adds up: none can take a project or an account past the tasks an import may leave
 * (MAX_TASKS_PER_PROJECT and MAX_TASKS_PER_ACCOUNT, store.js), the same ceilings a copy keeps to.
 */
import { all, get, run, tx } from './db.js';
import { HttpError, badRequest, dateOrNull } from './http-utils.js';
import {
  requireProjectRoom, activeProjectsOf, PRIORITIES, STATUSES,
  MAX_TASKS_PER_PROJECT, MAX_TASKS_PER_ACCOUNT, tasksOwnedBy, tooManyTasks, handleOf,
} from './store.js';
import { cycleIfAdded, DEPENDENCY_TYPES } from './schedule.js';
import { publish } from './events.js';
import { suite } from './platform.js';

const { entitlements } = suite;

/** Which app a bundle comes from (`ms-project`). */
const SOURCE = /^[a-z][a-z0-9-]{1,31}$/;
/** An id the browser made: the run's, or the file's (its GUID, or a hash). */
const REF = /^[\w-]{8,64}$/;
/** A task's id in the file: its UID, a number there, or any short id another app writes. */
const TASK_REF = /^[\w-]{1,64}$/;
/** The row that says which project a file made: no task ref can be this (TASK_REF). */
const PROJECT_REF = ':project';
/** The most one request brings. The browser sends a big project in pieces far under this. */
const MAX_TASKS = 2000;
const MAX_DEPENDENCIES = 4000;
const MAX_RESOURCES = 20;
/** As the app's own screens take them (api.js). */
const NAME_MAX = 120;
const DESCRIPTION_MAX = 4000;
const TITLE_MAX = 200;
const NOTES_MAX = 8000;
const PERSON_MAX = 200;
/** A lag of a year at most, as createDependency allows (store.js). */
const MAX_LAG_DAYS = 365;
/** Three levels at most, as validateParent allows (store.js). */
const MAX_LEVELS = 3;

const BUNDLE_KEYS = ['source', 'import_id', 'dry_run', 'project', 'tasks', 'dependencies'];
const PROJECT_KEYS = ['ref', 'name', 'description', 'start_date', 'end_date'];
const TASK_KEYS = [
  'ref', 'parent_ref', 'title', 'notes', 'start_date', 'end_date', 'progress', 'is_milestone',
  'status', 'priority', 'resources', 'people_note',
];
const RESOURCE_KEYS = ['name', 'email'];
const LINK_KEYS = ['predecessor_ref', 'successor_ref', 'type', 'lag_days'];

/* ------------------------------ the bundle -------------------------------- */

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const at = (path, key) => (path ? `${path}.${key}` : key);

/** 400 `field_invalid` at a place in the bundle, and why: `unknown`, `type`, `format`, `duplicate`. */
const invalid = (field, path, reason) => badRequest('field_invalid', { field, path, reason });
const missing = (field, path) => badRequest('field_required', { field, path });
const tooLong = (field, path, max) => badRequest('field_too_long', { field, path, max });

function onlyKeys(value, known, path) {
  for (const key of Object.keys(value)) if (!known.includes(key)) throw invalid(key, at(path, key), 'unknown');
}

function object(value, field, path, keys) {
  if (value == null) throw missing(field, path);
  if (!isObject(value)) throw invalid(field, path, 'type');
  onlyKeys(value, keys, path);
  return value;
}

function array(value, field, path) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw invalid(field, path, 'type');
  return value;
}

function flag(value, field, path) {
  if (value == null) return false;
  if (typeof value !== 'boolean') throw invalid(field, path, 'type');
  return value;
}

function optionalText(value, field, path) {
  if (value == null) return null;
  if (typeof value !== 'string') throw invalid(field, path, 'type');
  return value.trim() || null;
}

function requiredText(value, field, path, max) {
  const text = optionalText(value, field, path);
  if (!text) throw missing(field, path);
  return cut(text, max);
}

function matching(value, field, path, pattern) {
  if (value == null) throw missing(field, path);
  if (typeof value !== 'string') throw invalid(field, path, 'type');
  if (!pattern.test(value)) throw invalid(field, path, 'format');
  return value;
}

function choice(value, field, path, values, fallback) {
  if (value == null) return fallback;
  if (typeof value !== 'string') throw invalid(field, path, 'type');
  if (!values.includes(value)) throw invalid(field, path, 'format');
  return value;
}

function integer(value, field, path, min, max, fallback) {
  if (value == null) return fallback;
  if (!Number.isInteger(value)) throw invalid(field, path, 'type');
  if (value < min || value > max) throw badRequest('field_out_of_range', { field, path, min, max });
  return value;
}

/** A day the Gantt can draw (the app's own check), its refusal saying where it was. */
function day(value, field, path) {
  if (value == null) return null;
  try {
    return dateOrNull(value, field);
  } catch (err) {
    if (err instanceof HttpError) throw new HttpError(err.status, err.code, { ...err.extra, path });
    throw err;
  }
}

/** `text` in at most `max` characters, the last an ellipsis when it had more; never half an emoji. */
function cut(text, max) {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

function readTask(raw, path) {
  const task = object(raw, 'tasks', path, TASK_KEYS);
  const start = day(task.start_date, 'start_date', at(path, 'start_date'));
  let end = day(task.end_date, 'end_date', at(path, 'end_date'));
  const milestone = flag(task.is_milestone, 'is_milestone', at(path, 'is_milestone'));
  if (start && end && end < start) throw badRequest('end_before_start', { path });
  // A milestone takes one day (dates.js resolveSpan): the day it is on.
  if (milestone) end = start ?? end;
  const resources = array(task.resources, 'resources', at(path, 'resources'));
  if (resources.length > MAX_RESOURCES) throw tooLong('resources', at(path, 'resources'), MAX_RESOURCES);
  const progress = integer(task.progress, 'progress', at(path, 'progress'), 0, 100, 0);
  return {
    ref: matching(task.ref, 'ref', at(path, 'ref'), TASK_REF),
    parentRef: task.parent_ref == null ? null : matching(task.parent_ref, 'parent_ref', at(path, 'parent_ref'), TASK_REF),
    title: requiredText(task.title, 'title', at(path, 'title'), TITLE_MAX),
    notes: optionalText(task.notes, 'notes', at(path, 'notes')),
    start: milestone ? start ?? end : start,
    end,
    progress,
    milestone,
    status: choice(task.status, 'status', at(path, 'status'), STATUSES, progress === 100 ? 'done' : progress > 0 ? 'doing' : 'todo'),
    priority: choice(task.priority, 'priority', at(path, 'priority'), PRIORITIES, 'none'),
    resources: resources.map((r, i) => {
      const where = `${at(path, 'resources')}[${i}]`;
      const resource = object(r, 'resources', where, RESOURCE_KEYS);
      return {
        name: optionalText(resource.name, 'name', at(where, 'name'))?.slice(0, PERSON_MAX) ?? null,
        email: optionalText(resource.email, 'email', at(where, 'email'))?.slice(0, PERSON_MAX).toLowerCase() ?? null,
      };
    }).filter((r) => r.name || r.email),
    peopleNote: optionalText(task.people_note, 'people_note', at(path, 'people_note')),
  };
}

function readLink(raw, path) {
  const link = object(raw, 'dependencies', path, LINK_KEYS);
  return {
    predecessorRef: matching(link.predecessor_ref, 'predecessor_ref', at(path, 'predecessor_ref'), TASK_REF),
    successorRef: matching(link.successor_ref, 'successor_ref', at(path, 'successor_ref'), TASK_REF),
    type: choice(link.type, 'type', at(path, 'type'), DEPENDENCY_TYPES, 'FS'),
    lag: integer(link.lag_days, 'lag_days', at(path, 'lag_days'), -MAX_LAG_DAYS, MAX_LAG_DAYS, 0),
  };
}

/** The bundle a request carries, checked and as the import uses it, or a 400 that says where it is wrong. */
export function readBundle(body) {
  if (!isObject(body)) throw badRequest('invalid_json');
  onlyKeys(body, BUNDLE_KEYS, '');
  const source = matching(body.source, 'source', 'source', SOURCE);
  const importId = matching(body.import_id, 'import_id', 'import_id', REF);
  const dryRun = flag(body.dry_run, 'dry_run', 'dry_run');
  const project = object(body.project, 'project', 'project', PROJECT_KEYS);
  const start = day(project.start_date, 'start_date', 'project.start_date');
  const end = day(project.end_date, 'end_date', 'project.end_date');
  const tasks = array(body.tasks, 'tasks', 'tasks');
  if (tasks.length > MAX_TASKS) throw tooLong('tasks', 'tasks', MAX_TASKS);
  const links = array(body.dependencies, 'dependencies', 'dependencies');
  if (links.length > MAX_DEPENDENCIES) throw tooLong('dependencies', 'dependencies', MAX_DEPENDENCIES);
  const read = tasks.map((task, i) => readTask(task, `tasks[${i}]`));
  const seen = new Set();
  read.forEach((task, i) => {
    if (seen.has(task.ref)) throw invalid('ref', `tasks[${i}].ref`, 'duplicate');
    seen.add(task.ref);
  });
  return {
    source,
    importId,
    dryRun,
    project: {
      ref: matching(project.ref, 'ref', 'project.ref', REF),
      name: requiredText(project.name, 'name', 'project.name', NAME_MAX),
      description: optionalText(project.description, 'description', 'project.description'),
      start: start && end && end < start ? null : start,
      end,
    },
    tasks: read,
    links: links.map((link, i) => readLink(link, `dependencies[${i}]`)),
  };
}

/* ------------------------------ what it does ------------------------------ */

/** The rows of a file's refs that came in before: Map ref → row. */
const storedRefs = (userId, bundle) => new Map(all(
  'SELECT * FROM projects_import_refs WHERE user_id = ? AND source = ? AND file_ref = ?',
  userId, bundle.source, bundle.project.ref,
).map((row) => [row.ref, row]));

/** The project an earlier import of this file made, while it is the person's and out of the trash. */
function importedProject(refs, userId) {
  const row = refs.get(PROJECT_REF);
  if (!row?.project_id) return null;
  return get('SELECT * FROM projects_projects WHERE id = ? AND owner_id = ? AND deleted_at IS NULL',
    row.project_id, userId) ?? null;
}

/**
 * The plan's room for active projects as it is: `limit` null when there is no ceiling. A dry run
 * says it always, as Tasks' import says its lists' room.
 */
function roomOf(user) {
  const limit = entitlements.limit(user, 'projects.max');
  return { feature: 'projects.max', limit: limit ?? null, current: activeProjectsOf(user.id) };
}

/**
 * The people of a project one can give a task to, lowercased: whoever imports by their own address,
 * name and username; the rest of the team only by what its list shows them (their name, and their
 * username where people are shown it, store.js handleOf). Never by someone else's address: a dry
 * run's count of assigned tasks would tell whose an address is.
 */
function peopleOf(projectId, user) {
  const others = projectId
    ? all('SELECT u.* FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? AND u.id <> ?', projectId, user.id)
    : [];
  const byKey = new Map();
  const keysOf = (person) => (person.id === user.id
    ? [person.email, person.display_name, person.username]
    : [person.display_name, handleOf(person.username)]);
  for (const person of [user, ...others]) {
    for (const key of keysOf(person)) {
      if (typeof key === 'string' && key.trim() && !byKey.has(key.trim().toLowerCase())) {
        byKey.set(key.trim().toLowerCase(), person.id);
      }
    }
  }
  return byKey;
}

/**
 * Who a task goes to: the first of its resources (the browser sends them with the most work first)
 * who is someone of the project, as peopleOf knows them; else nobody. Someone else only with a plan
 * that assigns (store.js checkAssign). → { assigneeId, noted }: noted when the people it had don't
 * all go into that one assignee, so the notes say who they were.
 */
function assigneeOf(task, people, user, mayAssign) {
  let assigneeId = null;
  for (const r of task.resources) {
    const id = people.get(r.email ?? '') ?? people.get(r.name?.toLowerCase() ?? '');
    if (id != null && (id === user.id || mayAssign)) {
      assigneeId = id;
      break;
    }
  }
  const noted = task.resources.length > 1 || (task.resources.length === 1 && assigneeId == null);
  return { assigneeId, noted };
}

const kindOf = (row) => (row?.task_id != null ? 'task' : null);

/**
 * What a bundle would do for `user`, writing nothing: the project it goes into (one made before
 * from the same file, or a new one), the tasks still to make, what is left as it was, and the counts.
 */
function planOf(user, bundle) {
  const refs = storedRefs(user.id, bundle);
  const project = importedProject(refs, user.id);
  // A task's row counts only while it points into the project this file goes into: with a new
  // project (the old one in the trash, or someone else's now) the whole file comes in again.
  const known = new Map();
  if (project) {
    const ids = [...refs.values()].filter((row) => kindOf(row) === 'task').map((row) => row.task_id);
    const alive = new Map(ids.length ? all(
      'SELECT id, deleted_at FROM projects_tasks WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))',
      project.id, JSON.stringify(ids),
    ).map((row) => [row.id, row]) : []);
    for (const [ref, row] of refs) {
      if (kindOf(row) === 'task' && alive.has(row.task_id)) known.set(ref, { ...row, trashed: Boolean(alive.get(row.task_id).deleted_at) });
    }
  }
  const tasks = bundle.tasks.filter((task) => !known.has(task.ref));
  const mayAssign = entitlements.can(user, 'assign');
  const people = peopleOf(project?.id ?? null, user);
  const assigned = tasks.map((task) => ({ task, ...assigneeOf(task, people, user, mayAssign) }));
  const fresh = new Set(tasks.map((task) => task.ref));
  // Refs this same import made in an earlier piece count as new too.
  for (const [ref, row] of known) if (row.import_id === bundle.importId) fresh.add(ref);
  const links = bundle.links.filter((link) => fresh.has(link.predecessorRef) || fresh.has(link.successorRef));
  const limit = !project ? roomNeeded(user) : null;
  return {
    project,
    known,
    tasks: assigned,
    links,
    counts: {
      projects: project ? 0 : 1,
      tasks: tasks.length,
      phases: phaseCount(bundle, tasks),
      milestones: tasks.filter((task) => task.milestone).length,
      done: tasks.filter((task) => task.status === 'done').length,
      dependencies: links.length,
      assigned: assigned.filter((a) => a.assigneeId != null).length,
      people_noted: assigned.filter((a) => a.noted && a.task.peopleNote).length,
    },
    skipped: {
      tasks: bundle.tasks.length - tasks.length,
      dependencies: bundle.links.length - links.length,
    },
    limits: limit,
  };
}

/** How many of `tasks` some task of the bundle hangs from: the phases. */
function phaseCount(bundle, tasks) {
  const parents = new Set(bundle.tasks.map((task) => task.parentRef).filter(Boolean));
  return tasks.filter((task) => parents.has(task.ref)).length;
}

/**
 * Refuses a plan that would leave more tasks than an import may (store.js), in the project it goes
 * into or in all of the person's: each piece fits in one request, so the pieces of one file, or
 * of many, are counted with what is already there.
 */
function checkTaskCeilings(user, plan) {
  const adding = plan.tasks.length;
  if (!adding) return;
  const inProject = plan.project
    ? get('SELECT COUNT(*) AS n FROM projects_tasks WHERE project_id = ?', plan.project.id).n
    : 0;
  if (inProject + adding > MAX_TASKS_PER_PROJECT || tasksOwnedBy(user.id) + adding > MAX_TASKS_PER_ACCOUNT) {
    throw tooManyTasks();
  }
}

/** What the plan's projects.max says to one more active project: null when it fits. */
function roomNeeded(user) {
  const limit = entitlements.limit(user, 'projects.max');
  if (limit == null) return null;
  const current = activeProjectsOf(user.id);
  return current + 1 > limit ? { feature: 'projects.max', limit, current, needed: 1 } : null;
}

/** Notes a ref as brought in, pointing at what it made. */
function remember(userId, bundle, refValue, { project = null, task = null }) {
  run(`INSERT INTO projects_import_refs (user_id, source, file_ref, ref, import_id, project_id, task_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, source, file_ref, ref) DO UPDATE SET
         import_id = excluded.import_id, project_id = excluded.project_id, task_id = excluded.task_id,
         created_at = excluded.created_at`,
  userId, bundle.source, bundle.project.ref, refValue, bundle.importId, project, task);
}

/** A new project of the person's, as POST /api/projects makes one; never past their plan's room. */
function makeProject(user, bundle) {
  requireProjectRoom(user.id);
  const order = get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM projects_projects WHERE owner_id = ?', user.id).n;
  const id = Number(run(
    `INSERT INTO projects_projects (owner_id, name, description, color, icon, status, start_date, end_date, sort_order, settings)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
    user.id, bundle.project.name, bundle.project.description ? cut(bundle.project.description, DESCRIPTION_MAX) : null,
    '#0e7c86', '📁', bundle.project.start, bundle.project.end, order, '{}',
  ).lastInsertRowid);
  run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', id, user.id, 'owner');
  return get('SELECT * FROM projects_projects WHERE id = ?', id);
}

/** How many levels there are over a task, the task itself counted: 1 at the top. */
function levelOf(taskId) {
  let levels = 0;
  const seen = new Set();
  for (let row = get('SELECT id, parent_id FROM projects_tasks WHERE id = ?', taskId); row && !seen.has(row.id);
    row = row.parent_id ? get('SELECT id, parent_id FROM projects_tasks WHERE id = ?', row.parent_id) : null) {
    seen.add(row.id);
    levels += 1;
  }
  return levels;
}

/** Whether a task has links of its own, which a phase can't have (store.js hasLinks). */
const hasLinks = (taskId) => Boolean(get(
  'SELECT 1 AS x FROM dependencies WHERE (predecessor_id = ? OR successor_id = ?) AND deleted_at IS NULL LIMIT 1',
  taskId, taskId,
));

/**
 * The parent a new task can have: the one its parent ref names, made now or by an earlier import,
 * while it is in this project, out of the trash, not at the deepest level and without links of
 * its own (a phase has none). Else the top of the project, and counted.
 */
function parentFor(task, made, known, projectId) {
  if (!task.parentRef) return { parentId: null, moved: false };
  const id = made.get(task.parentRef) ?? known.get(task.parentRef)?.task_id ?? null;
  if (id == null) return { parentId: null, moved: true };
  const row = get('SELECT id, project_id, deleted_at FROM projects_tasks WHERE id = ?', id);
  if (!row || row.project_id !== projectId || row.deleted_at) return { parentId: null, moved: true };
  if (levelOf(id) >= MAX_LEVELS || hasLinks(id)) return { parentId: null, moved: true };
  return { parentId: id, moved: false };
}

/** A task's notes with who had it in the other app, when they don't all fit in its one assignee. */
function notesOf(task, noted) {
  const parts = [task.notes, noted ? task.peopleNote : null].filter(Boolean);
  return parts.length ? cut(parts.join('\n\n'), NOTES_MAX) : null;
}

/** One task as it was in the other app, written straight in with both its dates. */
function writeTask(projectId, user, { task, assigneeId, noted }, parentId) {
  const order = get(
    'SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM projects_tasks WHERE project_id = ? AND parent_id IS ?',
    projectId, parentId,
  ).n;
  const done = task.status === 'done';
  return Number(run(
    `INSERT INTO projects_tasks (project_id, parent_id, title, notes, status, start_date, end_date, duration_days,
       progress, priority, assignee_id, is_milestone, sort_order, created_by, updated_by, completed_at, completed_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    projectId, parentId, task.title, notesOf(task, noted), task.status, task.start, task.end,
    done ? 100 : task.progress, task.priority, assigneeId, task.milestone ? 1 : 0, order, user.id, user.id,
    done ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null, done ? user.id : null,
  ).lastInsertRowid);
}

/**
 * The links of the plan between tasks of this project: each one that can be, with what
 * createDependency checks (store.js), and the rest counted instead of refusing the import.
 */
function writeLinks(projectId, links, ids) {
  let dropped = 0;
  const edges = all('SELECT predecessor_id, successor_id FROM dependencies WHERE project_id = ? AND deleted_at IS NULL', projectId);
  const parents = new Set(all('SELECT parent_id FROM projects_tasks WHERE project_id = ? AND parent_id IS NOT NULL AND deleted_at IS NULL',
    projectId).map((row) => row.parent_id));
  let made = 0;
  for (const link of links) {
    const pre = ids(link.predecessorRef);
    const suc = ids(link.successorRef);
    const usable = pre != null && suc != null && pre !== suc && !parents.has(pre) && !parents.has(suc)
      && !get('SELECT 1 AS x FROM dependencies WHERE predecessor_id = ? AND successor_id = ?', pre, suc)
      && !cycleIfAdded(pre, suc, edges);
    if (!usable) {
      dropped += 1;
      continue;
    }
    run('INSERT INTO dependencies (project_id, predecessor_id, successor_id, type, lag_days) VALUES (?, ?, ?, ?, ?)',
      projectId, pre, suc, link.type, link.lag);
    edges.push({ predecessor_id: pre, successor_id: suc });
    made += 1;
  }
  return { made, dropped };
}

/** Everything `plan` says, in the transaction the caller holds. → what was made. */
function write(user, bundle, plan) {
  const created = !plan.project;
  const project = plan.project ?? makeProject(user, bundle);
  if (created) remember(user.id, bundle, PROJECT_REF, { project: project.id });
  const made = new Map();
  const tasks = [];
  let moved = 0;
  for (const entry of plan.tasks) {
    const { parentId, moved: up } = parentFor(entry.task, made, plan.known, project.id);
    if (up) moved += 1;
    const id = writeTask(project.id, user, entry, parentId);
    made.set(entry.task.ref, id);
    remember(user.id, bundle, entry.task.ref, { task: id });
    tasks.push({ ref: entry.task.ref, id });
  }
  const idOf = (ref) => made.get(ref) ?? plan.known.get(ref)?.task_id ?? null;
  const links = writeLinks(project.id, plan.links, idOf);
  run("UPDATE projects_projects SET updated_at = datetime('now') WHERE id = ?", project.id);
  return { project, created, tasks, moved, links };
}

/**
 * The import of a request's bundle for `user`: a dry run answers what would happen and changes
 * nothing; a real one does it all or nothing, refused with the suite's 402 `plan_limit` when a new
 * project doesn't fit in the plan.
 */
export function importProject(user, body, { req = null } = {}) {
  const bundle = readBundle(body);
  if (bundle.dryRun) {
    const plan = planOf(user, bundle);
    checkTaskCeilings(user, plan);
    return {
      dry_run: true,
      project: plan.project
        ? { id: plan.project.id, name: plan.project.name, created: false }
        : { id: null, name: bundle.project.name, created: true },
      tasks: [],
      counts: plan.counts,
      skipped: plan.skipped,
      limits: plan.limits,
      room: roomOf(user),
    };
  }

  // Counted and written with nothing awaited in between: two requests can't both fit in the last project's room.
  const { plan, made } = tx(() => {
    const planned = planOf(user, bundle);
    if (planned.limits) {
      const { plan: entitled } = entitlements.of(user);
      throw new HttpError(402, 'plan_limit', {
        feature: planned.limits.feature, limit: planned.limits.limit, current: planned.limits.current,
        needed: planned.limits.needed, plan: entitled.id, plan_name: entitled.name,
      });
    }
    checkTaskCeilings(user, planned);
    return { plan: planned, made: write(user, bundle, planned) };
  });

  publish({ type: made.created ? 'project' : 'change', projectId: made.project.id, by: user.id });
  // As a copy's import goes in the audit log: who, from where and how much; never a title.
  suite.audit?.record({
    action: 'projects.import', actor: user, req, targetType: 'project', targetId: made.project.id,
    meta: {
      module: 'projects', source: bundle.source, import_id: bundle.importId, ...plan.counts,
      dependencies: made.links.made, skipped: plan.skipped.tasks, project_created: made.created,
    },
  });
  return {
    dry_run: false,
    project: { id: made.project.id, name: made.project.name, created: made.created },
    tasks: made.tasks,
    counts: { ...plan.counts, dependencies: made.links.made },
    skipped: { ...plan.skipped, dependencies: plan.skipped.dependencies + made.links.dropped, placed_up: made.moved },
    limits: null,
  };
}
