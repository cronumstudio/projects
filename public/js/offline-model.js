/**
 * A change made without a signal, drawn on this device as the server would draw it, near enough.
 *
 * Offline a change goes to the queue (sync.js) and the server sees it only when the signal comes
 * back; meanwhile the person must see what they did. These functions take a project as reading it
 * gives it ({ project, tasks, dependencies }, tasks in tree order with their depth) and give it
 * back with the change in it. What the server works out on its own —the critical path, slack,
 * states that depend on others, a phase's progress— waits for it: when the queue has gone, the
 * project is read again and the server's version is drawn over this one.
 *
 * Something created offline has a provisional id (`tmp-…`, the kit's tempId), a string where the
 * server's are numbers: `sameId` compares both.
 *
 * Nothing here touches the page, the network or the device: the tests run it as it is.
 */
import { isTempId } from '../suite/outbox.js';
import { dayKey, addDays } from '../suite/days.js';

export { isTempId };

/** An id read from the page (a data-* attribute, a select's value): a number, or a provisional id as it is. */
export function asId(value) {
  if (value == null || value === '') return null;
  if (isTempId(value)) return value;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export const sameId = (a, b) => a != null && b != null && String(a) === String(b);

/** Today on this device's clock: the person's day, as the server reads it in their zone. UTC's is not it. */
const today = () => dayKey(new Date());

/** The state of a task by its own fields (the server's classifyState, without what depends on others). */
export function stateOf(task, day = today()) {
  if (task.status === 'done') return 'done';
  if (!task.start_date && !task.end_date) return 'undated';
  if (task.end_date && task.end_date < day) return 'overdue';
  if (task.blocked) return 'blocked';
  if (task.start_date && task.start_date > day) return 'upcoming';
  return 'in_progress';
}

/**
 * The tasks in tree order again, from each one's parent and its order among its siblings: depth,
 * whether it has parts, and a phase's dates as those of its parts (min start, max end).
 */
export function retree(tasks) {
  const children = new Map();
  const known = new Set(tasks.map((t) => String(t.id)));
  tasks.forEach((task, at) => {
    const parent = task.parent_id != null && known.has(String(task.parent_id)) ? String(task.parent_id) : '';
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push({ task, at });
  });
  for (const list of children.values()) {
    list.sort((a, b) => (a.task.sort_order ?? 0) - (b.task.sort_order ?? 0) || a.at - b.at);
  }
  const out = [];
  const walk = (parent, depth) => {
    for (const { task } of children.get(parent) || []) {
      const below = children.get(String(task.id)) || [];
      const placed = { ...task, depth, has_children: below.length > 0 };
      out.push(placed);
      walk(String(task.id), depth + 1);
    }
  };
  walk('', 0);
  // A phase spans its parts: from the bottom up, so a phase of phases sees its parts' new dates.
  for (let i = out.length - 1; i >= 0; i--) {
    const task = out[i];
    if (!task.has_children) continue;
    const parts = out.filter((t) => sameId(t.parent_id, task.id));
    const starts = parts.map((t) => t.start_date).filter(Boolean).sort();
    const ends = parts.map((t) => t.end_date).filter(Boolean).sort();
    if (starts.length) task.start_date = starts[0];
    if (ends.length) task.end_date = ends[ends.length - 1];
    if (parts.length) {
      const done = parts.every((t) => t.status === 'done');
      task.status = done ? 'done' : task.status === 'done' ? 'todo' : task.status;
      task.progress = Math.round(parts.reduce((sum, t) => sum + (t.status === 'done' ? 100 : t.progress || 0), 0) / parts.length);
    }
  }
  for (const task of out) task.state = task.has_children || task.pending ? stateOf(task) : task.state ?? stateOf(task);
  return out;
}

/** The project's counters from its tasks, as the server counts them. */
function recount(project, tasks) {
  if (!project) return project;
  const leaves = tasks.filter((t) => !t.has_children);
  const roots = tasks.filter((t) => t.depth === 0);
  const weight = roots.reduce((sum, t) => sum + 1, 0);
  const progress = weight ? Math.round(roots.reduce((sum, t) => sum + (t.status === 'done' ? 100 : t.progress || 0), 0) / weight) : 0;
  return {
    ...project,
    progress,
    total: leaves.length,
    done_count: leaves.filter((t) => t.status === 'done').length,
  };
}

const withTasks = (view, tasks, dependencies = view.dependencies) => {
  const placed = retree(tasks);
  return { ...view, tasks: placed, dependencies, project: recount(view.project, placed) };
};

/** A task made offline, with the fields the views read, as the server would answer it. */
export function newTask(view, { id, data, user = null, users = [] }) {
  const siblings = view.tasks.filter((t) => sameId(t.parent_id, data.parent_id ?? null) || (t.parent_id == null && data.parent_id == null));
  const now = new Date().toISOString();
  const assignee = data.assignee_id != null ? users.find((u) => sameId(u.id, data.assignee_id)) || null : null;
  const task = {
    id,
    project_id: view.project?.id ?? null,
    parent_id: data.parent_id ?? null,
    depth: 0,
    title: data.title,
    notes: data.notes ?? null,
    status: data.status || 'todo',
    start_date: data.start_date ?? null,
    end_date: data.end_date ?? null,
    duration: null,
    progress: data.progress ?? 0,
    expected: null,
    priority: data.priority || 'none',
    assignee_id: data.assignee_id ?? null,
    assignee,
    is_milestone: Boolean(data.is_milestone),
    dates_locked: false,
    duration_days: data.duration_days ?? null,
    anchor: data.anchor || 'dates',
    auto_scheduled: false,
    pinned_to_today: false,
    inherited_dates: false,
    has_children: false,
    state: null,
    blocked: false,
    blocked_by: [],
    slack: null,
    critical: false,
    conflicts: [],
    sort_order: siblings.reduce((max, t) => Math.max(max, t.sort_order ?? 0), -1) + 1,
    completed_at: data.status === 'done' ? now : null,
    created_at: now,
    updated_at: now,
    created_by: user?.id ?? null,
    files: [],
    pending: true,
  };
  return withTasks(view, [...view.tasks, task]);
}

/** Days from one date to another, both counted (the server's durationDays); null without both. */
const daysOf = (start, end) => (start && end
  ? Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86400000) + 1 : null);

/**
 * What the detail's «Milestone» switch sends (views.js), the same whether it goes now or waits for
 * the signal (changeTask draws it then). A milestone is a single day, the one it shows (the
 * server's resolveSpan, dates.js): its start, or its end when it only has that. Switched on, that
 * day becomes both its dates, so no span of before stays hidden behind the diamond, to come back
 * reversed or months long when it is switched off; switched off, it is a task of that one day. A
 * task the app placed by its duration stays on the day it showed. Without any day, only the flag.
 */
export function milestoneChange(task, on) {
  const day = task?.start_date || task?.end_date || null;
  const change = { is_milestone: Boolean(on) };
  return day ? { ...change, start_date: day, end_date: day, anchor: 'dates' } : change;
}

/** A task's fields changed. */
export function changeTask(view, id, changes, users = []) {
  const tasks = view.tasks.map((task) => {
    if (!sameId(task.id, id)) return task;
    const next = { ...task, ...changes, pending: true, updated_at: new Date().toISOString() };
    // Given both its dates (a bar moved, the milestone switch), its days are theirs, as the server
    // counts them: the panel's foot says them. With one, which of the other two follows is the
    // server's to work out (its anchor), and what was shown stays until it answers.
    if ('start_date' in changes && 'end_date' in changes) next.duration = daysOf(next.start_date, next.end_date);
    if ('assignee_id' in changes) next.assignee = changes.assignee_id == null ? null : users.find((u) => sameId(u.id, changes.assignee_id)) || task.assignee;
    if (changes.status === 'done' && task.status !== 'done') { next.completed_at = next.updated_at; next.progress = 100; }
    if (changes.status && changes.status !== 'done' && task.status === 'done') next.completed_at = null;
    next.state = stateOf(next);
    return next;
  });
  return withTasks(view, tasks);
}

/** Ids of a task and everything under it. */
function familyOf(tasks, id) {
  const ids = new Set([String(id)]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of tasks) {
      if (t.parent_id != null && ids.has(String(t.parent_id)) && !ids.has(String(t.id))) { ids.add(String(t.id)); grew = true; }
    }
  }
  return ids;
}

/** A task gone, with its parts and the links that touched them. */
export function removeTask(view, id) {
  const gone = familyOf(view.tasks, id);
  return withTasks(view, view.tasks.filter((t) => !gone.has(String(t.id))),
    view.dependencies.filter((d) => !gone.has(String(d.predecessor_id)) && !gone.has(String(d.successor_id))));
}

/** Siblings in the order `ids` says (the up and down arrows). */
export function reorderTasks(view, parentId, ids) {
  const order = new Map(ids.map((id, i) => [String(id), i]));
  return withTasks(view, view.tasks.map((t) => (order.has(String(t.id)) && (sameId(t.parent_id, parentId) || (t.parent_id == null && parentId == null))
    ? { ...t, sort_order: order.get(String(t.id)) } : t)));
}

/** A task taken to another phase or place: in front of `before_id`, or at the end. */
export function moveTask(view, id, { parent_id = null, before_id = null } = {}) {
  const moving = view.tasks.find((t) => sameId(t.id, id));
  if (!moving) return view;
  const siblings = view.tasks
    .filter((t) => !sameId(t.id, id) && (parent_id == null ? t.parent_id == null : sameId(t.parent_id, parent_id)))
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  const at = before_id == null ? siblings.length : Math.max(0, siblings.findIndex((t) => sameId(t.id, before_id)));
  siblings.splice(at < 0 ? siblings.length : at, 0, { ...moving, parent_id, pending: true });
  const order = new Map(siblings.map((t, i) => [String(t.id), i]));
  return withTasks(view, view.tasks.map((t) => (sameId(t.id, id)
    ? { ...t, parent_id, sort_order: order.get(String(t.id)), pending: true }
    : order.has(String(t.id)) ? { ...t, sort_order: order.get(String(t.id)) } : t)));
}

/** A task and its whole breakdown, `days` later (or earlier). */
export function shiftTask(view, id, days) {
  const family = familyOf(view.tasks, id);
  return withTasks(view, view.tasks.map((t) => (family.has(String(t.id))
    ? { ...t, start_date: addDays(t.start_date, days), end_date: addDays(t.end_date, days), pending: true }
    : t)));
}

/** A link between two tasks, as the server lists them. */
export function addDependency(view, { id, data }) {
  const dependency = {
    id,
    project_id: view.project?.id ?? null,
    predecessor_id: data.predecessor_id,
    successor_id: data.successor_id,
    type: data.type || 'FS',
    lag_days: data.lag_days || 0,
    pending: true,
  };
  return { view: { ...view, dependencies: [...view.dependencies, dependency] }, dependency };
}

export function removeDependency(view, id) {
  return { ...view, dependencies: view.dependencies.filter((d) => !sameId(d.id, id)) };
}

/** A project made offline, as the sidebar and the views read it. */
export function newProject({ id, data, user }) {
  const now = new Date().toISOString();
  return {
    id,
    owner_id: user?.id ?? null,
    name: data.name,
    description: data.description ?? null,
    color: data.color || '#0e7c86',
    icon: data.icon || '📁',
    status: data.status || 'active',
    deletes_on: null,
    start_date: data.start_date ?? null,
    end_date: data.end_date ?? null,
    sort_order: Number.MAX_SAFE_INTEGER,
    settings: data.settings || {},
    created_at: now,
    updated_at: now,
    is_mine: true,
    my_role: 'owner',
    members: [],
    invitations: [],
    progress: 0,
    total: 0,
    done_count: 0,
    overdue_count: 0,
    at_risk_count: 0,
    critical_count: 0,
    conflict_count: 0,
    actual_start: null,
    actual_end: null,
    slip: null,
    pending: true,
  };
}

/**
 * A provisional id the server has now named: the same thing everywhere it shows, under its real
 * id. Values equal to `from` (an id, a parent, a link's end) become `to`; nothing else changes.
 */
export function swapId(value, from, to) {
  if (value === from) return to;
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => { const n = swapId(v, from, to); if (n !== v) changed = true; return n; });
    return changed ? out : value;
  }
  if (value && typeof value === 'object') {
    let changed = false;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const n = swapId(v, from, to);
      if (n !== v) changed = true;
      out[k] = n;
    }
    return changed ? out : value;
  }
  return value;
}

/**
 * What goes to the server: a provisional id the queue already swapped arrives as a string of
 * digits ("57"); the fields that name something get it back as the number the server keeps.
 */
export function numericIds(body) {
  if (!body || typeof body !== 'object') return body;
  const idField = (key) => key === 'id' || key === 'ids' || key.endsWith('_id');
  const asNumber = (v) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v);
  const out = Array.isArray(body) ? [] : {};
  for (const [key, value] of Object.entries(body)) {
    if (idField(key)) out[key] = Array.isArray(value) ? value.map(asNumber) : asNumber(value);
    else out[key] = value;
  }
  return out;
}
