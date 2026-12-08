/**
 * What Projects shows of its things to the other modules of Cronum Work
 * (suite-core links.js): a task and a project as a card, found, created and
 * completed by Projects' own rules, with the permissions of whoever asks.
 *
 * A phase (a task with parts) is a task here too, as it is everywhere in
 * Projects: its state and dates come from its parts, so it is done when they
 * all are, and completing it from another module leaves it as it was.
 *
 * A card opens where a notice does (`?project=3&task=41`, main.js openTarget),
 * and its due date is the task's end: what "Add to Tasks" takes as its date.
 *
 * Seeing a thing is not changing it: `editable` says whether someone may (a
 * project's viewer only sees it), and the host lets only them link it, turn
 * «done together» on, or unlink what others linked (suite-core links.js).
 *
 * On its own Projects has no links and none of this is called.
 */
import { get, all, inChunks } from './db.js';
import {
  projectAccess, taskAccess, isMember, visibleProjectIds, projectTasksMany,
  createTask, updateTask, FINISHED,
} from './store.js';
import { recipients } from './events.js';
import { str, notFound } from './http-utils.js';
import { likeOf } from './suite/links.js';

const SEARCH_LIMIT = 20;

/** `IN (?, ?…)` for a list of ids. */
const marks = (ids) => `(${ids.map(() => '?').join(',')})`;

/** The ids written as read() reads them back: "41", never "041" or "4.1" (those are left to read()). */
const plainIds = (ids) => [...new Set(Array.from(ids, String))]
  .filter((id) => Number.isSafeInteger(Number(id)) && String(Number(id)) === id);

/**
 * Some projects with their tasks derived as a card needs them —a phase's state
 * and dates from its parts, a task with only a duration on the dates the
 * scheduler gives it— and nothing more (no slack, critical path or files):
 * id → { project, tasks: Map }, or the Error its schedule threw. Read at once
 * for all of them.
 */
function derivedProjects(projectIds) {
  const ids = [...new Set(projectIds)];
  const projects = inChunks(ids, (m, chunk) => all(
    `SELECT * FROM projects_projects WHERE id IN (${m})`, ...chunk,
  ));
  const derived = projectTasksMany(projects, { files: false, schedule: false });
  return new Map(projects.map((project) => {
    const tasks = derived.get(project.id);
    return [project.id, tasks instanceof Error ? tasks : { project, tasks: new Map(tasks.map((t) => [t.id, t])) }];
  }));
}

/** A task's card, from its project and that project's derived tasks. */
function taskCard({ project, tasks }, id) {
  const task = tasks.get(id);
  const phase = task.parent_id ? tasks.get(task.parent_id) : null;
  return {
    id: task.id,
    title: task.title,
    state: task.status === 'done' ? 'done' : 'open',
    ...(task.end_date ? { due: task.end_date } : {}),
    where: phase ? `${project.name} › ${phase.title}` : project.name,
    url: `?project=${project.id}&task=${task.id}`,
  };
}

/**
 * A task's card as its row says it, for one whose project's schedule can't be read: its title,
 * its state and where it is, without the dates its project would have given it.
 */
function plainCard(id) {
  const row = get(`SELECT t.id, t.title, t.status, t.end_date, p.id AS project_id, p.name, ph.title AS phase
                   FROM projects_tasks t JOIN projects_projects p ON p.id = t.project_id
                   LEFT JOIN projects_tasks ph ON ph.id = t.parent_id WHERE t.id = ?`, id);
  return {
    id: row.id,
    title: row.title,
    state: row.status === 'done' ? 'done' : 'open',
    where: row.phase ? `${row.name} › ${row.phase}` : row.name,
    url: `?project=${row.project_id}&task=${row.id}`,
  };
}

/**
 * The cards of some tasks (`{ id, project_id }` rows), as Projects shows them.
 * Each project is read and derived once, all of them at the same time.
 */
function taskCards(rows) {
  const projects = derivedProjects(rows.map((row) => row.project_id));
  return rows.map((row) => {
    const entry = projects.get(row.project_id);
    if (!(entry instanceof Error)) return taskCard(entry, row.id);
    console.error(`[projects] project ${row.project_id} read without its schedule for a card: ${entry.message}`);
    return plainCard(row.id);
  });
}

/** A project's card: done once finished or archived, due on its target date. */
const projectCard = (project) => ({
  id: project.id,
  title: project.name,
  state: FINISHED.includes(project.status) ? 'done' : 'open',
  ...(project.end_date ? { due: project.end_date } : {}),
  url: `?project=${project.id}`,
});

/**
 * Whether someone may change a project or one of its tasks, not only see it (suite-core links.js
 * `editable`): Projects' own rule for changing them (requireEdit: its
 * owner, a manager or a member, never a viewer nor someone only offered a place). Whoever only sees
 * it can't link it, turn «done together» on so that someone else's tick completes it, or unlink
 * what its editors linked. Refused, in the trash or not there at all: no.
 */
function mayEdit(user, access) {
  if (user?.id == null) return false;
  try {
    access(user.id);
    return true;
  } catch {
    return false;
  }
}

/** The projects someone can add tasks to: not finished, and where they are more than a viewer. */
function editableProjects(user) {
  return visibleProjectIds(user.id)
    .map((id) => {
      try {
        return projectAccess(id, user.id, { requireEdit: true }).project;
      } catch {
        return null;
      }
    })
    .filter((p) => p && !FINISHED.includes(p.status))
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
}

/** Where "Add to Projects" goes when no project is chosen: the active one they touched last. */
function defaultProjectOf(user) {
  const projects = editableProjects(user);
  const active = projects.filter((p) => p.status === 'active')
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) || b.id - a.id);
  const chosen = active[0] || projects[0];
  if (!chosen) throw notFound('project_not_found');
  return chosen.id;
}

export const cards = {
  task: {
    read(user, id) {
      // One in its project's trash is gone, for its links too, until it is brought back.
      const row = get('SELECT id, project_id FROM projects_tasks WHERE id = ? AND deleted_at IS NULL', Number(id));
      if (!row) return 'gone';
      // Only whoever takes part in its project sees it; the host itself (no user) may read it.
      if (user && !isMember(row.project_id, user.id)) return null;
      return taskCards([row])[0];
    },
    /**
     * read() of many ids at once (suite-core links.js, a list of links): the same answer
     * for each, in a fixed number of queries, each project derived once. An id it leaves
     * out —one of a project whose schedule can't be read, or not written plainly— is asked
     * of read() alone.
     */
    readMany(user, ids) {
      const out = new Map();
      const wanted = plainIds(ids);
      if (!wanted.length) return out;
      const found = new Map(inChunks(wanted.map(Number), (m, chunk) => all(
        `SELECT id, project_id FROM projects_tasks WHERE id IN (${m}) AND deleted_at IS NULL`, ...chunk,
      )).map((row) => [String(row.id), row]));
      // Only whoever takes part in its project sees it (isMember); the host itself (no user) may read it.
      const mine = user ? new Set(visibleProjectIds(user.id)) : null;
      const shown = [];
      for (const id of wanted) {
        const row = found.get(id);
        if (!row) out.set(id, 'gone');
        else if (mine && !mine.has(row.project_id)) out.set(id, null);
        else shown.push(row);
      }
      const projects = derivedProjects(shown.map((row) => row.project_id));
      for (const row of shown) {
        const entry = projects.get(row.project_id);
        if (entry && !(entry instanceof Error)) out.set(String(row.id), taskCard(entry, row.id));
      }
      return out;
    },
    search(user, text) {
      const ids = visibleProjectIds(user.id);
      if (!ids.length) return [];
      const query = String(text || '').trim();
      // Archived projects stay out, as they do from the sidebar and from Next.
      const rows = query
        ? all(`SELECT t.id, t.project_id FROM projects_tasks t JOIN projects_projects p ON p.id = t.project_id
               WHERE t.project_id IN ${marks(ids)} AND p.status != 'archived' AND t.deleted_at IS NULL AND t.title LIKE ? ESCAPE '\\'
               ORDER BY t.status = 'done', t.id DESC LIMIT ?`, ...ids, likeOf(query), SEARCH_LIMIT)
        // Nothing typed yet: the latest open ones (a phase whose parts are all done is not).
        : all(`SELECT t.id, t.project_id FROM projects_tasks t JOIN projects_projects p ON p.id = t.project_id
               WHERE t.project_id IN ${marks(ids)} AND p.status != 'archived' AND t.status != 'done' AND t.deleted_at IS NULL
               ORDER BY t.id DESC LIMIT ?`, ...ids, SEARCH_LIMIT);
      return taskCards(rows).filter((card) => query || card.state === 'open');
    },
    /**
     * "Add to Projects": a task in the project chosen, or in the active one
     * they touched last, by Projects' rules (they must be able to edit it). It
     * ends when what it comes from is due.
     */
    create(user, { title, place, from } = {}) {
      const { project } = projectAccess(Number(place) || defaultProjectOf(user), user.id, { requireEdit: true });
      const due = /^\d{4}-\d{2}-\d{2}/.test(String(from?.due || '')) ? String(from.due).slice(0, 10) : null;
      return createTask(project.id, user.id, {
        // A longer title from another module is cut to Projects' length, not refused.
        title: str(String(title ?? '').slice(0, 200), { field: 'title', min: 1, max: 200 }),
        ...(due ? { end_date: due } : {}),
      }).id;
    },
    /** The projects someone can add tasks to, in the sidebar's order. */
    places(user) {
      return editableProjects(user).map((p) => ({ id: p.id, name: p.name }));
    },
    /**
     * What "done together" does here: the task marked done or open again, as
     * its checkbox does. A phase is done when all its parts are and only then,
     * so it is left as it is.
     */
    complete(user, id, done) {
      const { task } = taskAccess(Number(id), user?.id, { requireEdit: true });
      if (get('SELECT 1 AS x FROM projects_tasks WHERE parent_id = ? AND deleted_at IS NULL LIMIT 1', task.id)) return;
      if ((task.status === 'done') === Boolean(done)) return;
      updateTask(task.id, user.id, { status: done ? 'done' : 'todo' });
    },
    /** Whether this person may change it (a phase too): by its project, as its checkbox. */
    editable(user, id) {
      return mayEdit(user, (userId) => taskAccess(Number(id), userId, { requireEdit: true }));
    },
    audience(id) {
      const row = get('SELECT project_id FROM projects_tasks WHERE id = ?', Number(id));
      return row ? recipients(row.project_id) : [];
    },
  },
  project: {
    read(user, id) {
      const project = get('SELECT * FROM projects_projects WHERE id = ?', Number(id));
      // In the trash it is gone for the links too; restored, it comes back.
      if (!project || project.deleted_at) return 'gone';
      if (user && !isMember(project.id, user.id)) return null;
      return projectCard(project);
    },
    /** read() of many ids at once, in a fixed number of queries (see task.readMany). */
    readMany(user, ids) {
      const out = new Map();
      const wanted = plainIds(ids);
      if (!wanted.length) return out;
      const found = new Map(inChunks(wanted.map(Number), (m, chunk) => all(
        `SELECT * FROM projects_projects WHERE id IN (${m})`, ...chunk,
      )).map((project) => [String(project.id), project]));
      const mine = user ? new Set(visibleProjectIds(user.id)) : null;
      for (const id of wanted) {
        const project = found.get(id);
        if (!project || project.deleted_at) out.set(id, 'gone');
        else out.set(id, mine && !mine.has(project.id) ? null : projectCard(project));
      }
      return out;
    },
    search(user, text) {
      const ids = visibleProjectIds(user.id);
      if (!ids.length) return [];
      return all(`SELECT * FROM projects_projects WHERE id IN ${marks(ids)} AND status != 'archived'
                  AND name LIKE ? ESCAPE '\\' ORDER BY status = 'done', sort_order, id LIMIT ?`,
      ...ids, likeOf(String(text || '').trim()), SEARCH_LIMIT).map(projectCard);
    },
    /** Whether this person may change it: its owner, a manager or a member. */
    editable(user, id) {
      return mayEdit(user, (userId) => projectAccess(Number(id), userId, { requireEdit: true }));
    },
    audience: (id) => recipients(Number(id)),
  },
};
