/**
 * What every converter of another app's schedule shares (mspdi.js, gan.js): Projects' limits, the
 * tree of tasks cut to the levels Projects has, and the links placed between tasks without
 * children. Pure, so it runs in a Worker and in the tests.
 *
 * The rules are the same whatever the file:
 *
 * - Projects has three levels: a phase deeper than the second is dissolved, what it had going to
 *   the level above, its name kept in the notes (`path`).
 * - Projects links only tasks without children: a link that touches a phase goes to one of its
 *   tasks (a phase before: the one of it that ends last; a phase after: the one that starts
 *   first), or is left out when it can't (a phase with no tasks, a link to itself, one twice, one
 *   that would close a loop).
 */

/** Projects' levels (server/store.js validateParent). */
export const MAX_LEVELS = 3;
/** A lag of a year at most, as Projects allows (store.js createDependency). */
export const MAX_LAG_DAYS = 365;
/** Projects' texts (server/api.js). */
export const TITLE_MAX = 200;
export const NOTES_MAX = 8000;
export const NAME_MAX = 120;
export const DESCRIPTION_MAX = 4000;

/** A file a converter can't read, with the code the page turns into a sentence (import.errors.*). */
export class ImportError extends Error {
  constructor(code) {
    super(code);
    this.name = 'ImportError';
    this.code = code;
  }
}

/** A template's {placeholders} filled; one without a value stays as written. */
export const fill = (template, values) => template.replace(/\{(\w+)\}/g, (whole, key) => values[key] ?? whole);

/** `text` in at most `max` characters, the last an ellipsis when it had more. */
export const cut = (text, max) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** A whole number from a file's text, or `fallback`. */
export function int(value, fallback = null) {
  const n = value == null ? NaN : Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

/** A short, stable id of a text: for a file that has none of its own. */
export function hashOf(text) {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
  }
  return `h-${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

/** `day` (YYYY-MM-DD) moved `n` days on the calendar. */
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Calendar days from `start` to `end`, both counted. */
export const spanDays = (start, end) => Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;

/** A lag in whole days, within the year Projects allows. */
export const lagDays = (days) => Math.max(-MAX_LAG_DAYS, Math.min(MAX_LAG_DAYS, Math.round(days)));

/** A task's status by its progress, as Projects counts it. */
export const statusOf = (progress) => (progress === 100 ? 'done' : progress > 0 ? 'doing' : 'todo');

/**
 * The last day of `days` working days from `start`, both counted, `working(day)` saying which days
 * are: the day a Gantt app draws as a task's end. A start on a day off counts from the next working
 * one; a calendar with no working day at all counts every day.
 */
export function endOf(start, days, working) {
  if (days <= 1 && working(start)) return start;
  let day = start;
  let counted = 0;
  for (let step = 0; step < days * 7 + 800; step += 1) {
    if (working(day)) counted += 1;
    if (counted >= days) return day;
    day = addDays(day, 1);
  }
  return addDays(start, Math.max(0, days - 1));
}

/** Monday to Friday: the working week of a file that has no calendar of its own. */
export function weekday(day) {
  const d = new Date(`${day}T00:00:00Z`).getUTCDay();
  return d !== 0 && d !== 6;
}

/**
 * The tree of `rows`, each { ref, parent } with its parent row or null, a parent always before its
 * children. Each row gets `depth` (1 at the top) and `kids`; a phase deeper than Projects' levels
 * `dissolved`; `home`, the row it goes under in Projects; and `path`, the dissolved phases in
 * between, for its notes. → the rows that make tasks in Projects, in their order.
 */
export function shapeTree(rows) {
  for (const row of rows) row.kids = [];
  for (const row of rows) {
    row.depth = row.parent ? row.parent.depth + 1 : 1;
    row.parent?.kids.push(row);
  }
  for (const row of rows) {
    row.dissolved = row.depth >= MAX_LEVELS && row.kids.length > 0;
    let parent = row.parent;
    const path = [];
    while (parent && parent.dissolved) {
      path.unshift(parent);
      parent = parent.parent;
    }
    row.home = parent;
    row.path = path;
  }
  return rows.filter((row) => !row.dissolved);
}

/**
 * The links between the rows of a tree (shapeTree, each row with its `start` and `end`):
 * place(before, after) → { pre, suc, moved } when the link can be, the rows it lands on, `moved`
 * when that isn't the pair it was given; null when it can't.
 */
export function linker() {
  const leaves = (row) => (row.kids.length ? row.kids.flatMap(leaves) : row.dissolved ? [] : [row]);
  /** The row a link's end lands on: itself, or for a phase the one of it that ends last (before) or starts first (after). */
  function landOf(row, side) {
    if (!row.kids.length) return row;
    const all = leaves(row).filter((leaf) => (side === 'before' ? leaf.end : leaf.start));
    if (!all.length) return null;
    return side === 'before'
      ? all.reduce((best, leaf) => (leaf.end > best.end ? leaf : best))
      : all.reduce((best, leaf) => (leaf.start < best.start ? leaf : best));
  }
  const pairs = new Set();
  const next = new Map();
  /** Whether `to` reaches `from` already, so a link from → to would close a loop. */
  function reaches(from, to) {
    const seen = new Set();
    const queue = [from];
    while (queue.length) {
      const here = queue.pop();
      if (here === to) return true;
      if (seen.has(here)) continue;
      seen.add(here);
      queue.push(...(next.get(here) ?? []));
    }
    return false;
  }
  return (before, after) => {
    const pre = landOf(before, 'before');
    const suc = landOf(after, 'after');
    if (!pre || !suc || pre === suc || pairs.has(`${pre.ref}>${suc.ref}`) || reaches(suc.ref, pre.ref)) return null;
    pairs.add(`${pre.ref}>${suc.ref}`);
    if (!next.has(pre.ref)) next.set(pre.ref, []);
    next.get(pre.ref).push(suc.ref);
    return { pre, suc, moved: pre !== before || suc !== after };
  };
}

/** What a bundle's tasks add up to, for the preview: the counts every source says. */
export function countsOf(tasks, links, people) {
  const phases = new Set(tasks.map((task) => task.parent_ref).filter(Boolean));
  return {
    tasks: tasks.length,
    phases: tasks.filter((task) => phases.has(task.ref)).length,
    milestones: tasks.filter((task) => task.is_milestone).length,
    done: tasks.filter((task) => task.status === 'done').length,
    dependencies: links.length,
    people,
  };
}
