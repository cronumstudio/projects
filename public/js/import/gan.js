/**
 * GanttProject's own file (.gan, an XML), turned into the bundle Projects' import takes
 * (server/import.js), with what came over and what didn't. Pure, like mspdi.js: it runs in a Worker
 * (convert-worker.js) and in the tests, against GanttProject's own sample file among others.
 *
 *   convertGan(text, { fileName, words }) → { bundle: { project, tasks, dependencies }, summary }
 *
 * The rules, from what GanttProject writes (its TaskSaver, CalendarSaver and AssignmentSaver):
 *
 * - <task> elements nest: the hierarchy is the nesting, a task with tasks inside it is a phase,
 *   three levels at most (tree.js).
 * - `start` is a day (yyyy-MM-dd) and `duration` counts the working days of the file's calendar,
 *   so the end is worked out from it: the last working day the duration reaches, the day
 *   GanttProject draws as the end. The start stays as the file has it. A milestone
 *   (`meeting="true"`) takes one day, its start.
 * - The calendar: <default-week> marks the weekend days with "1" (Saturday and Sunday when there
 *   is none), `only-show-weekends` makes them working days, and each <date> under <calendars> is a
 *   holiday (type HOLIDAY, or none), a weekend day worked (WORKING_DAY) or only a note (NEUTRAL);
 *   one with no year comes back every year.
 * - <depend> sits on the predecessor, its `id` the successor. Type 1=SS, 2=FS, 3=FF, 4=SF;
 *   `difference` is the lag in working days. A link that touches a phase goes to one of its tasks
 *   (tree.js).
 * - `complete` is the progress; `priority` 3/0/1/2/4 is lowest/low/normal/high/highest.
 * - The one <allocation responsible="true"> of a task becomes its assignee when they are someone
 *   of the project; when they aren't, or the task has more people, the notes name them all. With
 *   no one responsible the people go by load, most first, the server taking the first who is
 *   someone of the project (as mspdi.js). A resource's `contacts` is their address when it is one.
 * - The notes, the task's link and its own custom columns go to its notes. Baselines (<previous>),
 *   costs and rates, date constraints (thirdDate), vacations and the calendar are counted as lost.
 *
 * `words` are the lines written into notes, in the person's language: { people, link, outline },
 * each with its {placeholder}.
 */
import { parseXml, child, childrenOf } from './xml.js';
import {
  ImportError, TITLE_MAX, NOTES_MAX, NAME_MAX, DESCRIPTION_MAX, fill, cut, int, hashOf, addDays, spanDays,
  lagDays, statusOf, shapeTree, linker, countsOf, endOf,
} from './tree.js';

export { endOf };
export const SOURCE = 'ganttproject';

const TYPES = { 1: 'SS', 2: 'FS', 3: 'FF', 4: 'SF' };
const PRIORITIES = { 3: 'low', 0: 'low', 1: 'none', 2: 'high', 4: 'urgent' };
/** The attributes of <default-week>, Sunday first as Date.getUTCDay() counts. */
const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The notes' lines when none are given: what they carry, with no words (the page gives them, import.notes.*). */
export const DEFAULT_WORDS = { people: '{names}', link: '{url}', outline: '{path}' };

const attr = (node, name) => {
  const value = node?.attrs[name]?.trim();
  return value ? value : null;
};
const yes = (value) => value === 'true';
/** Every element named `name` under `node`, at any depth. */
const deep = (node, name) => (node?.children ?? []).flatMap((c) => (c.name === name ? [c] : []).concat(deep(c, name)));

/**
 * The file's working calendar: working(day) for a YYYY-MM-DD, and whether it has days off at all
 * (when it hasn't, working days and calendar days are the same).
 */
function calendarOf(root) {
  const calendars = child(root, 'calendars');
  const week = deep(calendars, 'default-week')[0];
  const weekend = WEEK.map((day, i) => (week ? week.attrs[day] === '1' : i === 0 || i === 6));
  const showOnly = deep(calendars, 'only-show-weekends')[0]?.attrs.value === 'true';
  const once = new Map();
  const yearly = new Map();
  for (const date of childrenOf(calendars, 'date')) {
    const month = int(date.attrs.month);
    const day = int(date.attrs.date);
    if (!month || !day) continue;
    const type = attr(date, 'type') ?? 'HOLIDAY';
    if (type === 'NEUTRAL') continue;
    const md = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const year = int(date.attrs.year);
    if (year) once.set(`${year}-${md}`, type);
    else yearly.set(md, type);
  }
  function working(day) {
    const set = once.get(day) ?? yearly.get(day.slice(5));
    if (set) return set === 'WORKING_DAY';
    return showOnly || !weekend[new Date(`${day}T00:00:00Z`).getUTCDay()];
  }
  const daysOff = once.size > 0 || yearly.size > 0 || (!showOnly && weekend.some(Boolean));
  return { working, daysOff, present: Boolean(calendars) };
}

/** GanttProject writes a task's link URL-encoded (java.net.URLEncoder); "http://" alone is none. */
function linkOf(value) {
  if (!value) return null;
  let url = value;
  try {
    url = decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    // Not encoded after all: as it is.
  }
  url = url.trim();
  return url && url !== 'http://' ? url : null;
}

/**
 * The bundle of a .gan file, and its summary: what comes (counts), what is good to know (warnings)
 * and what doesn't come (lost), each a count the preview turns into a sentence. Throws ImportError
 * `not_xml` or `not_gan`.
 */
export function convertGan(text, { fileName = '', words = DEFAULT_WORDS } = {}) {
  let root;
  try {
    root = parseXml(text);
  } catch {
    throw new ImportError('not_xml');
  }
  if (root.name !== 'project' || !child(root, 'tasks')) throw new ImportError('not_gan');
  const say = { ...DEFAULT_WORDS, ...words };
  const calendar = calendarOf(root);

  const lost = {
    calendars: calendar.present ? 1 : 0,
    baselines: new Set(deep(child(root, 'previous'), 'previous-task').map((node) => node.attrs.id)).size,
    costs: 0, constraints: 0, vacations: deep(child(root, 'vacations'), 'vacation').length, links_dropped: 0,
  };
  const warn = {
    links_moved: 0, lag_rounded: 0, lag_working: 0, people_collapsed: 0, levels_flattened: 0,
    calendar_days: 0, custom_noted: 0,
  };

  /* ----------------------------- people and columns ------------------------ */

  const resources = new Map();
  for (const r of deep(child(root, 'resources'), 'resource')) {
    const contacts = attr(r, 'contacts');
    resources.set(r.attrs.id, { name: attr(r, 'name'), email: contacts && EMAIL.test(contacts) ? contacts : null });
    if (childrenOf(r, 'rate').some((rate) => Number(rate.attrs.value) > 0)) lost.costs += 1;
  }
  const allocated = new Map();
  for (const a of childrenOf(child(root, 'allocations'), 'allocation')) {
    const resource = resources.get(a.attrs['resource-id']);
    const taskId = a.attrs['task-id'];
    if (!resource || taskId == null) continue;
    if (!allocated.has(taskId)) allocated.set(taskId, []);
    allocated.get(taskId).push({ ...resource, responsible: yes(a.attrs.responsible), load: Number(a.attrs.load) || 0 });
  }
  // A task's own columns: those the person made, not the ones GanttProject works out (simple-select).
  const columns = new Map();
  for (const p of childrenOf(child(child(root, 'tasks'), 'taskproperties'), 'taskproperty')) {
    if (p.attrs.type === 'custom' && !child(p, 'simple-select')) columns.set(p.attrs.id, attr(p, 'name') ?? p.attrs.id);
  }

  /* -------------------------------- tasks ---------------------------------- */

  const rows = [];
  const byId = new Map();
  (function walk(nodes, parent) {
    for (const node of nodes) {
      if (node.name !== 'task' || node.attrs.id == null) continue;
      const row = { node, ref: String(node.attrs.id).trim(), parent };
      if (!/^[\w-]{1,64}$/.test(row.ref) || byId.has(row.ref)) continue;
      rows.push(row);
      byId.set(row.ref, row);
      walk(node.children, row);
    }
  }(child(root, 'tasks').children, null));
  shapeTree(rows);

  const tasks = [];
  for (const row of rows) {
    const { attrs } = row.node;
    const milestone = yes(attrs.meeting);
    const start = DAY.test(attrs.start ?? '') ? attrs.start : null;
    const duration = Math.max(0, int(attrs.duration, 0));
    row.start = start;
    row.end = start && !milestone && duration > 0 ? endOf(start, duration, calendar.working) : start;
    if (row.dissolved) {
      warn.levels_flattened += 1;
      continue;
    }
    if (!row.kids.length && !milestone && start && calendar.daysOff && spanDays(start, row.end) > duration) warn.calendar_days += 1;
    if (attrs.thirdDate) lost.constraints += 1;
    if (Number(attrs['cost-manual-value'] ?? 0) > 0) lost.costs += 1;

    const notes = [];
    const own = child(row.node, 'notes')?.text.trim();
    if (own) notes.push(own.replace(/\r\n?/g, '\n'));
    if (row.path.length) notes.push(fill(say.outline, { path: row.path.map((p) => p.node.attrs.name ?? '').join(' › ') }));
    const url = linkOf(attr(row.node, 'webLink'));
    if (url) notes.push(fill(say.link, { url }));
    const custom = childrenOf(row.node, 'customproperty')
      .filter((p) => columns.has(p.attrs['taskproperty-id']) && attr(p, 'value'))
      .map((p) => `${columns.get(p.attrs['taskproperty-id'])}: ${attr(p, 'value')}`);
    if (custom.length) {
      notes.push(custom.join('\n'));
      warn.custom_noted += custom.length;
    }

    const people = (allocated.get(row.ref) ?? []).sort((a, b) => b.responsible - a.responsible || b.load - a.load);
    const named = fill(say.people, { names: people.map((p) => p.name ?? p.email).filter(Boolean).join(', ') });
    const responsible = people.find((p) => p.responsible) ?? null;
    if (people.length > 1) warn.people_collapsed += 1;
    // The responsible one, or no one: when there are more, the notes name them all from the start.
    if (responsible && people.length > 1) notes.push(named);

    const progress = Math.min(100, Math.max(0, int(attrs.complete, 0)));
    const task = {
      ref: row.ref,
      parent_ref: row.home?.ref ?? null,
      title: cut(attr(row.node, 'name') ?? `#${row.ref}`, TITLE_MAX),
      notes: notes.length ? cut(notes.join('\n\n'), NOTES_MAX) : null,
      start_date: start,
      end_date: row.end,
      progress,
      is_milestone: milestone,
      status: statusOf(progress),
      priority: PRIORITIES[attrs.priority] ?? 'none',
    };
    if (people.length) {
      const whom = responsible ? [responsible] : people.slice(0, 20);
      task.resources = whom.map((p) => ({ name: p.name, email: p.email }));
      if (!(responsible && people.length > 1)) task.people_note = named;
    }
    tasks.push(task);
  }

  /* -------------------------------- links ---------------------------------- */

  const links = [];
  const place = linker();
  for (const row of rows) {
    for (const depend of childrenOf(row.node, 'depend')) {
      const after = byId.get(String(depend.attrs.id ?? '').trim());
      const placed = after ? place(row, after) : null;
      if (!placed) {
        lost.links_dropped += 1;
        continue;
      }
      const difference = int(depend.attrs.difference, 0);
      const lag = lagDays(difference);
      if (lag !== difference) warn.lag_rounded += 1;
      if (lag && calendar.daysOff) warn.lag_working += 1;
      if (placed.moved) warn.links_moved += 1;
      links.push({ predecessor_ref: placed.pre.ref, successor_ref: placed.suc.ref, type: TYPES[depend.attrs.type] ?? 'FS', lag_days: lag });
    }
  }

  /* ------------------------------- the project ----------------------------- */

  const base = fileName.replace(/\.[^.]+$/, '').trim();
  const name = attr(root, 'name') ?? (base || 'GanttProject');
  const starts = rows.map((row) => row.start).filter(Boolean).sort();
  const ends = rows.map((row) => row.end).filter(Boolean).sort();
  const description = child(root, 'description')?.text.trim();
  const bundle = {
    project: {
      ref: hashOf(`gan|${attr(root, 'name') ?? ''}|${attr(root, 'company') ?? ''}|${base}`),
      name: cut(name, NAME_MAX),
      description: description ? cut(description, DESCRIPTION_MAX) : null,
      start_date: starts[0] ?? null,
      end_date: ends.at(-1) ?? null,
    },
    tasks,
    dependencies: links,
  };
  return {
    bundle,
    summary: { counts: countsOf(tasks, links, resources.size), warnings: warn, lost },
  };
}
