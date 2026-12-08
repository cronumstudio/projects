/**
 * What Projects gives Cronum Work's daily summary (suite-core, the host's `day`):
 *
 *  · agenda — in the morning, what someone has to do today: the open tasks
 *    without parts of their active projects that ended before today, however
 *    long ago (overdue, dated by their end), or whose days take in today (a
 *    task floating on today counts as today). Theirs as the calendar's «Only
 *    mine» counts them (whose.js): assigned to them, or to nobody in a project
 *    they may edit. The days are the ones the chart
 *    draws, as on the calendar (calendar.js). All of today's, and of what is
 *    overdue the oldest DAY_LIMIT (or the host's `limit`), with how many are
 *    overdue in all (`overdueTotal`): a cap over both left today's out behind
 *    200 overdue ones.
 *  · done — in the evening, the tasks they finished on a day of theirs, in the
 *    projects they take part in, by who finished them (`completed_by`):
 *    who changed a done task last, as shifting its phase, did not
 *    do it. A row from before keeps `updated_by` as its guess. `completed_at` is a UTC
 *    instant (SQLite's datetime('now')): it is read on the person's day, in
 *    their zone, never by its date in UTC.
 *
 * The host calls both inside the person's zone (inZoneOf): a floating task is
 * on today where they are. On its own Projects has no daily summary and none
 * of this is called.
 */
import { all } from './db.js';
import { visibleProjects, visibleProjectIds, projectTasksMany } from './store.js';
import { isCalendarDate, addDays } from './dates.js';
import { currentZone, dayIn, isoInstant } from './suite/time.js';
import { editableAmong, isTheirs } from './whose.js';

/** The most each list answers: the oldest of the agenda, the latest of what was done. */
export const DAY_LIMIT = 200;

/** The host's `limit` (suite-core 0.280.0) when it gives a sound one, never above `most`; else `most`. */
export const capOf = (limit, most = DAY_LIMIT) => (Number.isInteger(limit) && limit > 0 ? Math.min(limit, most) : most);

/** Many ids as one parameter of a statement. */
const IN_IDS = '(SELECT value FROM json_each(?))';

/** What a task without parts is to the summary, as on the calendar. */
const typeOf = (task) => (task.is_milestone ? 'milestone' : 'task');

/** Under its title: the project, and the phase it is in. */
const whereOf = (projectName, phaseTitle) => (phaseTitle ? `${projectName} › ${phaseTitle}` : projectName);

export const day = {
  /**
   * The open tasks of `user` for `today` ('YYYY-MM-DD', theirs): overdue by their end, the rest
   * today. A host that passes `limit` (suite-core 0.276.0) takes `{ items, overdueTotal }`; an
   * older one, the list alone.
   */
  agenda(user, { today, limit } = {}) {
    if (!user || !isCalendarDate(today)) return [];
    const projects = visibleProjects(user.id).filter((project) => project.status === 'active');
    if (!projects.length) return [];
    // Only the dates: no files, slack or critical path.
    const derived = projectTasksMany(projects, { files: false, schedule: false });
    const editable = editableAmong(user.id, projects);
    const items = [];
    for (const project of projects) {
      const tasks = derived.get(project.id);
      if (tasks instanceof Error) {
        console.error(`[projects] project ${project.id} left out of the daily summary: ${tasks.message}`);
        continue;
      }
      const byId = new Map(tasks.map((task) => [task.id, task]));
      for (const task of tasks) {
        if (task.has_children || task.status === 'done') continue;
        if (!isTheirs(task, user.id, editable.has(project.id))) continue;
        let date = null;
        if (task.pinned_to_today) date = today;
        else if (!task.end_date) continue;
        else if (task.end_date < today) date = task.end_date;
        else if ((task.start_date || task.end_date) <= today) date = today;
        else continue;
        const phase = task.parent_id ? byId.get(task.parent_id) : null;
        items.push({
          type: typeOf(task),
          id: task.id,
          title: task.title,
          date,
          where: whereOf(project.name, phase?.title),
          url: `?project=${project.id}&task=${task.id}`,
          mine: true,
        });
      }
    }
    // The oldest first; on one day, in the sidebar's order and each project's tree order.
    items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    // The oldest `cap` overdue and today's up to `cap`, each apart: the overdue never push today's out.
    const cap = capOf(limit);
    const overdue = items.filter((item) => item.date < today);
    const todays = items.filter((item) => item.date === today);
    const answer = [...overdue.slice(0, cap), ...(limit === undefined ? todays : todays.slice(0, cap))];
    // A host that asks with `limit` reads the total; an older one takes only the list.
    return limit === undefined ? answer : { items: answer, overdueTotal: overdue.length };
  },

  /** The tasks `user` finished on `day` ('YYYY-MM-DD', theirs), the latest first. */
  done(user, { day: date, limit } = {}) {
    if (!user || !isCalendarDate(date)) return [];
    const ids = visibleProjectIds(user.id);
    if (!ids.length) return [];
    const zone = currentZone();
    // Every zone's day falls between the day before and the day after in UTC: those rows, then
    // the ones on the person's day where they are. A stamp starts with its date, so comparing
    // the text by dates takes SQLite's and ISO's alike. A phase is done by its parts: only those.
    const rows = all(
      `SELECT t.id, t.title, t.completed_at, t.project_id, t.is_milestone,
              p.name AS project_name, ph.title AS phase_title
       FROM projects_tasks t
       JOIN projects_projects p ON p.id = t.project_id
       LEFT JOIN projects_tasks ph ON ph.id = t.parent_id
       WHERE t.project_id IN ${IN_IDS} AND t.status = 'done' AND COALESCE(t.completed_by, t.updated_by) = ? AND t.deleted_at IS NULL
         AND t.completed_at >= ? AND t.completed_at < ?
         AND NOT EXISTS (SELECT 1 FROM projects_tasks c WHERE c.parent_id = t.id AND c.deleted_at IS NULL)`,
      JSON.stringify(ids), user.id, addDays(date, -1), addDays(date, 2),
    );
    return rows
      .map((row) => ({ row, at: isoInstant(row.completed_at) }))
      .filter(({ at }) => at && dayIn(zone, at) === date)
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.row.id - a.row.id))
      .slice(0, capOf(limit))
      .map(({ row, at }) => ({
        type: typeOf(row),
        id: row.id,
        title: row.title,
        at,
        where: whereOf(row.project_name, row.phase_title),
        url: `?project=${row.project_id}&task=${row.id}`,
        kind: 'completed',
      }));
  },
};
