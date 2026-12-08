/**
 * What Projects shows on Cronum Work's calendar (the host's /calendar/): the
 * projects someone takes part in, their phases, tasks and milestones, each on
 * the days it takes.
 *
 * The days are the ones the chart draws, not the stored columns: of start, end
 * and duration only two are kept (dates.js resolveSpan), a task with only a
 * duration goes right after its predecessor or on today (schedule.js
 * placeFloating), a phase wraps its parts, and a project takes its own dates
 * and the time its tasks take, whichever reaches further: its deadline shows
 * though its tasks end before it, and tasks that run late show too. Each project is read and derived once, all of them at the
 * same time (store.js projectTasksMany), as the cards are.
 *
 * Whatever has a single date takes that day. Whatever has none is left out.
 * A project whose schedule can't be read is left out too (and logged), not the
 * others. Archived projects stay out, as they do from the sidebar.
 *
 * On its own Projects has no calendar and none of this is called.
 */
import { visibleProjects, projectTasksMany, FINISHED } from './store.js';
import { isCalendarDate } from './dates.js';
import { editableAmong, isTheirs } from './whose.js';

/** The most items one call answers: the earliest ones are kept. */
export const CALENDAR_LIMIT = 2000;

/** [start, end] of something with these dates: one day when only one is there, null with none. */
function spanOf(start, end) {
  if (!start && !end) return null;
  return { start: start || end, end: end || start };
}

/** What a row of the plan is on the calendar: a part with parts is a phase, as everywhere in Projects. */
const typeOf = (task) => (task.has_children ? 'phase' : task.is_milestone ? 'milestone' : 'task');

/** One project's items: the project itself, then its tasks in tree order. */
function itemsOf(project, tasks, userId, edits) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  // Its own dates and its tasks', the earliest start to the latest end.
  const roots = tasks.filter((t) => t.depth === 0);
  const starts = [project.start_date, ...roots.map((t) => t.start_date)].filter(Boolean).sort();
  const ends = [project.end_date, ...roots.map((t) => t.end_date)].filter(Boolean).sort();
  const items = [];
  const span = spanOf(starts[0], ends[ends.length - 1]);
  if (span) {
    items.push({
      type: 'project',
      id: project.id,
      title: project.name,
      ...span,
      state: FINISHED.includes(project.status) ? 'done' : 'open',
      where: '',
      url: `?project=${project.id}`,
      // A project has nobody assigned: it is "mine" for whoever owns it.
      mine: project.owner_id === userId,
    });
  }
  for (const task of tasks) {
    const days = spanOf(task.start_date, task.end_date);
    if (!days) continue;
    const phase = task.parent_id ? byId.get(task.parent_id) : null;
    items.push({
      type: typeOf(task),
      id: task.id,
      title: task.title,
      // A milestone is already one day (resolveSpan).
      ...days,
      state: task.status === 'done' ? 'done' : 'open',
      where: phase ? `${project.name} › ${phase.title}` : project.name,
      url: `?project=${project.id}&task=${task.id}`,
      // Assigned to them, or to nobody where they may edit: as «For today» counts it (whose.js).
      mine: isTheirs(task, userId, edits),
    });
  }
  return items;
}

export const calendar = {
  /**
   * What `user` has with a day in [from, to] (both included, YYYY-MM-DD): whatever
   * overlaps it, the earliest first, at most CALENDAR_LIMIT.
   */
  range(user, { from, to, limit } = {}) {
    if (!user || !isCalendarDate(from) || !isCalendarDate(to) || to < from) return [];
    const projects = visibleProjects(user.id);
    if (!projects.length) return [];
    // Only the dates: no files, slack or critical path.
    const derived = projectTasksMany(projects, { files: false, schedule: false });
    const editable = editableAmong(user.id, projects);
    const items = projects.flatMap((project) => {
      const tasks = derived.get(project.id);
      if (tasks instanceof Error) {
        console.error(`[projects] project ${project.id} left out of the calendar: ${tasks.message}`);
        return [];
      }
      return itemsOf(project, tasks, user.id, editable.has(project.id));
    });
    return items
      .filter((item) => item.start <= to && item.end >= from)
      .sort((a, b) => a.start.localeCompare(b.start))
      // The host's `limit` (suite-core 0.280.0), never above Projects' own.
      .slice(0, Number.isInteger(limit) && limit > 0 ? Math.min(limit, CALENDAR_LIMIT) : CALENDAR_LIMIT);
  },
};
