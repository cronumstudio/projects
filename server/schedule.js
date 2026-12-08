/**
 * Scheduling: dependencies, critical path and date rescheduling.
 *
 * A pure module: it takes tasks and dependencies and returns numbers. It
 * touches neither the database nor the clock, so it can be checked against a
 * graph worked out by hand, which is the only way to trust this.
 *
 * ── The table ───────────────────────────────────────────────────────────────
 * Every dependency says the same thing with different endpoints:
 *
 *     endpoint_of_the_successor  >=  endpoint_of_the_predecessor  +  lag
 *
 * The three operations of this file —detecting conflicts, computing slack and
 * proposing dates— come out of that one table. Writing the four kinds
 * separately in three different places is asking for an off-by-one-day error
 * in the cell nobody looks at, and those errors don't raise errors: they give
 * believable, false numbers.
 *
 * Intervals are [start, end) with the end open (see dates.js). That is why
 * "finish to start" without lag is plainly `successor_start >= predecessor_end`,
 * without any loose +1.
 */
import { toDayNumber, fromDayNumber, toInterval, resolveSpan, todayStr } from './dates.js';

export const DEPENDENCY_TYPES = ['FS', 'SS', 'FF', 'SF'];

/** What each type means, in words, for the texts an assistant reads (mcp-tools.js). */
export const TYPE_NAMES = {
  FS: 'when it finishes',   // the successor starts when the predecessor ends
  SS: 'at the same time',   // they start together
  FF: 'finish together',
  SF: 'the successor ends when the other starts',
};

/** The heart of it: which endpoint of each task (its start or its end) enters the constraint. */
const ENDPOINTS = {
  FS: { predecessor: 'end', successor: 'start' },
  SS: { predecessor: 'start', successor: 'start' },
  FF: { predecessor: 'end', successor: 'end' },
  SF: { predecessor: 'start', successor: 'end' },
};

const endpointsOf = (type) => ENDPOINTS[type] || ENDPOINTS.FS;

/* ------------------------------- graph ------------------------------------ */

/**
 * Topological order (Kahn). It also says whether some node was left unplaced,
 * which is how a cycle shows itself.
 */
export function topologicalOrder(ids, edges) {
  const degree = new Map(ids.map((id) => [id, 0]));
  const outgoing = new Map(ids.map((id) => [id, []]));
  const incoming = new Map(ids.map((id) => [id, []]));

  for (const e of edges) {
    if (!degree.has(e.predecessor_id) || !degree.has(e.successor_id)) continue;
    outgoing.get(e.predecessor_id).push(e);
    incoming.get(e.successor_id).push(e);
    degree.set(e.successor_id, degree.get(e.successor_id) + 1);
  }

  const queue = ids.filter((id) => degree.get(id) === 0);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const e of outgoing.get(id)) {
      const remaining = degree.get(e.successor_id) - 1;
      degree.set(e.successor_id, remaining);
      if (remaining === 0) queue.push(e.successor_id);
    }
  }
  return { order, outgoing, incoming, hasCycle: order.length !== ids.length };
}

/**
 * A path of dependencies between two tasks, if there is one. It is used to be
 * able to say *where* a cycle would close instead of a bare "can't be done".
 * @returns {number[]|null} ids from `from` to `to`, both included
 */
export function pathBetween(from, to, edges) {
  const outgoing = new Map();
  for (const e of edges) {
    if (!outgoing.has(e.predecessor_id)) outgoing.set(e.predecessor_id, []);
    outgoing.get(e.predecessor_id).push(e.successor_id);
  }
  const visited = new Set([from]);
  const path = [from];

  const search = (current) => {
    if (current === to) return true;
    for (const next of outgoing.get(current) || []) {
      if (visited.has(next)) continue;
      visited.add(next);
      path.push(next);
      if (search(next)) return true;
      path.pop();
    }
    return false;
  };

  return search(from) ? [...path] : null;
}

/**
 * Would creating this dependency close a cycle? It does if the successor can
 * already reach the predecessor following the arrows that already exist.
 * @returns {number[]|null} the path that would close it, or null if there is no cycle
 */
export const cycleIfAdded = (predecessorId, successorId, edges) =>
  (predecessorId === successorId
    ? [predecessorId, successorId]
    : pathBetween(successorId, predecessorId, edges));

/* ------------------------- placing the floating ones ---------------------- */

/**
 * Resolves the three time parameters of each task and places the ones that
 * only have a duration.
 *
 * A task with a duration but no dates can't be drawn by itself, so the program
 * places it: right after its predecessor if it has one, and floating on
 * **today** if it has none. The second is on purpose: that way work that isn't
 * scheduled yet shows in the middle of the chart instead of hiding, and it
 * moves by itself day by day until someone gives it a date.
 *
 * The walk goes in topological order so that a floating task whose predecessor
 * also floats is placed after it, and not before.
 *
 * It mutates the rows it gets. It is called before deriving, because phases
 * take their dates from their children and by then the children must have them.
 */
export function placeFloating(rows, dependencies = [], { today = todayStr() } = {}) {
  // First pass: complete the third parameter of everything that can be. It has
  // to be done whole before placing anything, because a floating task may
  // depend on a task whose end was still undeduced.
  const floating = [];
  for (const t of rows) {
    // Which pair is stored, looked at BEFORE resolving: afterwards it can no
    // longer be known, because the third parameter is filled like the other two
    // and every task seems to have dates of its own.
    const dur = Number.isInteger(t.duration_days) && t.duration_days > 0;
    if (t.start_date && t.end_date) t.anchor = 'dates';
    else if (t.start_date && dur) t.anchor = 'start_duration';
    else if (t.end_date && dur) t.anchor = 'end_duration';
    else if (dur) t.anchor = 'duration';
    else t.anchor = 'dates';

    const span = resolveSpan(t);
    t.start_date = span.start_date;
    t.end_date = span.end_date;
    t.requested_duration = span.floating ? span.duration : null;
    t.auto_scheduled = false;
    t.pinned_to_today = false;
    if (span.floating) floating.push(t.id);
  }
  if (!floating.length) return rows;

  const byId = new Map(rows.map((t) => [t.id, t]));
  const edges = dependencies.filter(
    (d) => byId.has(d.predecessor_id) && byId.has(d.successor_id),
  );
  const { order, incoming } = topologicalOrder(rows.map((t) => t.id), edges);
  const pending = new Set(floating);
  // Whatever is left out of the order (a cycle in the database) is placed at
  // the end on today, instead of staying undrawn.
  const walk = [...order, ...floating.filter((id) => !order.includes(id))];

  for (const id of walk) {
    if (!pending.has(id)) continue;
    pending.delete(id);
    const t = byId.get(id);

    let start = toDayNumber(today);
    let anchored = false;
    for (const edge of incoming.get(id) || []) {
      const pred = byId.get(edge.predecessor_id);
      if (!pred?.start_date || !pred?.end_date) continue;
      const ends = endpointsOf(edge.type);
      const lag = Number(edge.lag_days) || 0;
      const interval = toInterval(pred);
      // The same rearranging as in proposeReschedule: the constraint becomes a
      // minimum for the start of this task.
      const minimum = interval[ends.predecessor] + lag
        - (ends.successor === 'end' ? t.requested_duration : 0);
      if (!anchored || minimum > start) { start = minimum; anchored = true; }
    }

    t.start_date = fromDayNumber(start);
    t.end_date = fromDayNumber(start + t.requested_duration - 1);
    t.auto_scheduled = true;
    t.pinned_to_today = !anchored;
  }
  return rows;
}

/* ---------------------------- main computation ---------------------------- */

/** Only what has both dates set can be scheduled. */
const schedulable = (t) => Boolean(t.start_date && t.end_date);

/**
 * The dependencies the computation takes: between tasks it can schedule (`byId`), and only
 * while both are open. What is done has already happened, whatever its dates say: it no
 * longer waits for its predecessor, nor holds back what follows it, as it doesn't block it
 * (store.js, deriveTasks). Counted, the plan of a finished task gave conflicts that were
 * history and rescheduling moved it into the future, or delayed what could already start.
 * Slack, conflicts and new dates come out of these same links.
 */
const bindingEdges = (dependencies, byId) => dependencies.filter((d) => {
  const pre = byId.get(d.predecessor_id);
  const suc = byId.get(d.successor_id);
  return pre && suc && pre.status !== 'done' && suc.status !== 'done';
});

/**
 * Slack, critical path and conflicts.
 *
 * Slack is "how many days this can slip before it pushes the end of the
 * project or breaks a dependency". The reference end is the last day the
 * project takes **right now**, not the target date: that way the critical path
 * always exists and means "this is what sets the delivery date". How far it
 * strays from the target is counted apart, on the project.
 *
 * @returns {{byTask: Map<number, object>, conflicts: object[], projectEnd: number, hasCycle: boolean}}
 */
export function computeSchedule(tasks, dependencies = []) {
  const active = tasks.filter(schedulable);
  const byId = new Map(active.map((t) => [t.id, t]));
  const interval = new Map(active.map((t) => [t.id, toInterval(t)]));
  const durationOf = (id) => interval.get(id).end - interval.get(id).start;

  // A dependency with one of its tasks without dates can't be computed, and one with a task
  // already done no longer binds (bindingEdges); both are kept and drawn, but they don't
  // enter the computation.
  const edges = bindingEdges(dependencies, byId);

  const ids = active.map((t) => t.id);
  const { order, outgoing, hasCycle } = topologicalOrder(ids, edges);

  // With a cycle (which the API prevents, but a database edited by hand could
  // have) whatever can be computed is, and nothing blows up: the nodes left
  // out of the order go without slack instead of hanging the server.
  const placed = new Set(order);

  const projectEnd = active.length
    ? Math.max(...active.map((t) => interval.get(t.id).end))
    : 0;

  /* --- backward pass: until when each task can end --- */
  const lateEnd = new Map(ids.map((id) => [id, projectEnd]));

  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    let cap = lateEnd.get(id);

    for (const edge of outgoing.get(id) || []) {
      const ends = endpointsOf(edge.type);
      const lag = Number(edge.lag_days) || 0;
      const endS = lateEnd.get(edge.successor_id);
      const startS = endS - durationOf(edge.successor_id);

      // Y_predecessor <= X_successor − lag
      const limit = (ends.successor === 'start' ? startS : endS) - lag;
      // If what limits is the start of this task, it is carried to its end by
      // adding the duration: slack is always measured on the end.
      const endLimit = ends.predecessor === 'start' ? limit + durationOf(id) : limit;

      if (endLimit < cap) cap = endLimit;
    }
    lateEnd.set(id, cap);
  }

  /* --- slack and critical path --- */
  const byTask = new Map();
  for (const t of tasks) {
    if (!schedulable(t) || !placed.has(t.id)) {
      byTask.set(t.id, {
        slack: null, critical: false, conflicts: [], uncomputed: schedulable(t),
      });
      continue;
    }
    const slack = lateEnd.get(t.id) - interval.get(t.id).end;
    byTask.set(t.id, {
      slack,
      critical: slack <= 0,
      conflicts: [],
      uncomputed: false,
    });
  }

  /* --- conflicts: dependencies that today's dates don't respect --- */
  const conflicts = [];
  for (const edge of edges) {
    const ends = endpointsOf(edge.type);
    const lag = Number(edge.lag_days) || 0;
    const pred = interval.get(edge.predecessor_id);
    const succ = interval.get(edge.successor_id);

    const required = pred[ends.predecessor] + lag;
    const actual = succ[ends.successor];
    if (actual >= required) continue;

    const conflict = {
      dependency_id: edge.id,
      predecessor_id: edge.predecessor_id,
      successor_id: edge.successor_id,
      predecessor_title: byId.get(edge.predecessor_id).title,
      successor_title: byId.get(edge.successor_id).title,
      type: edge.type,
      lag_days: lag,
      days: required - actual,   // how many days late the constraint is
    };
    conflicts.push(conflict);
    byTask.get(edge.successor_id).conflicts.push(conflict);
  }

  return { byTask, conflicts, projectEnd, hasCycle };
}

/* ------------------------------ rescheduling ------------------------------ */

/**
 * Which dates would be needed so that no dependency is left broken.
 *
 * It only pushes forward and never changes the duration of anything: moving
 * tasks earlier on its own initiative surprises whoever had placed them by
 * hand, and the point of this is to resolve delays, not to reorganize the
 * project. What is done never moves: its links no longer bind (bindingEdges),
 * so nothing pushes it, and it pushes nothing.
 *
 * It returns the list of changes without applying them. The caller decides
 * whether to save them; that way the preview and the save use exactly the same
 * computation.
 */
export function proposeReschedule(tasks, dependencies = []) {
  const active = tasks.filter(schedulable);
  const byId = new Map(active.map((t) => [t.id, t]));
  const edges = bindingEdges(dependencies, byId);

  const ids = active.map((t) => t.id);
  const { order, incoming } = topologicalOrder(ids, edges);

  // It works on a copy: nothing is touched until everything is computed, and
  // each task uses the ALREADY adjusted dates of its predecessors.
  const planned = new Map(active.map((t) => [t.id, toInterval(t)]));

  for (const id of order) {
    const current = planned.get(id);
    const dur = current.end - current.start;
    let start = current.start;

    for (const edge of incoming.get(id) || []) {
      const ends = endpointsOf(edge.type);
      const lag = Number(edge.lag_days) || 0;
      const pred = planned.get(edge.predecessor_id);

      // X_successor >= Y_predecessor + lag, turned into a minimum for the start
      const minimum = pred[ends.predecessor] + lag
        - (ends.successor === 'end' ? dur : 0);
      if (minimum > start) start = minimum;
    }
    planned.set(id, { start, end: start + dur });
  }

  const changes = [];
  for (const t of active) {
    const before = toInterval(t);
    const after = planned.get(t.id);
    if (after.start === before.start) continue;
    changes.push({
      id: t.id,
      title: t.title,
      days: after.start - before.start,
      from: { start_date: t.start_date, end_date: t.end_date },
      to: {
        start_date: fromDayNumber(after.start),
        end_date: fromDayNumber(after.end - 1),
      },
    });
  }
  return changes;
}
