/**
 * A project's statistics: what feeds the dashboard.
 *
 * A pure module over the tasks already derived. The burndown is rebuilt from
 * the real history —from when each task was marked done—, not from a snapshot
 * saved every night: no background process is needed and the past cannot fall
 * out of step with the present.
 */
import { daysBetween, addDays, todayStr } from './dates.js';
import { currentZone, dayIn, isoInstant } from './suite/time.js';

/**
 * The states the dashboard counts, in the order it shows them. Only keys: the
 * browser names each one (`task.state.<key>`) in the language of whoever reads.
 */
export const DASHBOARD_STATES = [
  'overdue', 'at_risk', 'blocked', 'in_progress', 'upcoming', 'undated', 'done',
];

/**
 * The day a task was taken as done, as YYYY-MM-DD, in `zone`: the person's, as their today
 * is. Its stamp is an instant in UTC: cut to its date, a task done at eight in the evening in
 * New York counted the next day, and one done at half past midnight in Madrid the day before.
 */
function doneDate(t, zone) {
  if (t.status !== 'done') return null;
  const at = isoInstant(t.completed_at || t.updated_at || t.created_at);
  return at ? dayIn(zone, at) : null;
}

/**
 * Burndown points: how many tasks were still open each day.
 *
 * The real line stops at today —there is no data from the future, and drawing
 * it flat to the end would give the impression that nothing else is going to
 * happen—. The ideal one goes straight down from the total to zero.
 */
function burndown(leaves, { start, end, today }) {
  if (!start || !end) return null;

  const days = daysBetween(start, end);
  if (days < 0) return null;
  // Some sixty points at most: beyond that the line reads no better and the
  // SVG fills up with nodes nobody is going to look at.
  const step = Math.max(1, Math.ceil((days + 1) / 60));

  const total = leaves.length;
  // The zone of whoever asks (the suite runs each request in it), the same as `today`.
  const zone = currentZone();
  const doneOn = leaves.map((t) => doneDate(t, zone)).filter(Boolean).sort();

  const points = [];
  for (let d = 0; d <= days; d += step) {
    const date = addDays(start, d);
    const alreadyDone = doneOn.filter((f) => f <= date).length;
    points.push({
      date,
      remaining: date <= today ? total - alreadyDone : null,
      ideal: Math.round((total * (1 - d / Math.max(1, days))) * 10) / 10,
    });
  }
  // The last day always goes in, even when it doesn't fall right on a step.
  if (points[points.length - 1].date !== end) {
    const alreadyDone = doneOn.filter((f) => f <= end).length;
    points.push({
      date: end,
      remaining: end <= today ? total - alreadyDone : null,
      ideal: 0,
    });
  }
  return { start, end, today, total, points };
}

/**
 * @param {object[]} tasks    the project's derived tasks, in tree order
 * @param {object}   project  a row of projects
 * @param {Map}      users    id → { display_name, avatar_color }
 */
export function projectStats(tasks, project, users = new Map()) {
  const today = todayStr();
  // Only tasks without a breakdown count: a phase is the sum of its parts, and
  // counting it as well would count the same work twice.
  const leaves = tasks.filter((t) => !t.has_children);

  const byState = DASHBOARD_STATES.map((key) => ({
    key,
    n: leaves.filter((t) => t.state === key).length,
  })).filter((e) => e.n > 0);

  const people = new Map();
  for (const t of leaves) {
    const key = t.assignee_id ?? 0;
    if (!people.has(key)) {
      const u = users.get(t.assignee_id);
      people.set(key, {
        user_id: t.assignee_id ?? null,
        // Nobody assigned: null, and the browser says so in its language.
        display_name: u?.display_name || null,
        avatar_color: u?.avatar_color || '#8a9099',
        total: 0, done_count: 0, open_count: 0, overdue_count: 0, at_risk_count: 0,
      });
    }
    const row = people.get(key);
    row.total++;
    if (t.status === 'done') row.done_count++;
    else row.open_count++;
    if (t.state === 'overdue') row.overdue_count++;
    if (t.state === 'at_risk') row.at_risk_count++;
  }
  const byPerson = [...people.values()]
    .sort((a, b) => b.open_count - a.open_count || b.total - a.total);

  const starts = leaves.map((t) => t.start_date).filter(Boolean).sort();
  const ends = leaves.map((t) => t.end_date).filter(Boolean).sort();
  const start = project.start_date || starts[0] || null;
  const end = ends[ends.length - 1] || project.end_date || null;

  const milestones = tasks
    .filter((t) => t.is_milestone && t.start_date)
    .map((t) => ({ id: t.id, title: t.title, date: t.start_date, state: t.state }))
    .sort((a, b) => a.date.localeCompare(b.date));

  let weight = 0;
  let done = 0;
  for (const t of tasks.filter((x) => x.depth === 0)) {
    const w = Math.max(1, t.duration || 1);
    weight += w;
    done += w * t.progress;
  }

  return {
    progress: weight ? Math.round(done / weight) : 0,
    total: leaves.length,
    done_count: leaves.filter((t) => t.status === 'done').length,
    critical_count: leaves.filter((t) => t.critical && t.status !== 'done').length,
    by_state: byState,
    by_person: byPerson,
    milestones,
    burndown: burndown(leaves, { start, end, today }),
    // How far it goes past the target date, if there is one.
    target_date: project.end_date || null,
    actual_end: ends[ends.length - 1] || null,
    slip: (project.end_date && ends.length)
      ? daysBetween(project.end_date, ends[ends.length - 1]) : null,
  };
}
