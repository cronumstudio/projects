/**
 * The board, without the DOM: which column each task goes in, how full each one
 * is against its limit, and what dropping a task on a column would do. It is
 * checked without a browser (test/board-model.test.js); board.js draws it.
 *
 * A column is a task's status, the one the list, the chart and the assistant
 * already use: Pending, In progress, Waiting and Done. Moving a card is changing
 * that status, nothing else, so the board needs nothing of its own in the
 * database but the limits, which are the project's settings.
 *
 * The cards are the tasks without a breakdown. A phase's status comes from its
 * parts (it is done when they all are), so it would be a card that can't be
 * moved; its name goes on each of its tasks' cards instead.
 */

/** The columns, in the order work flows through them. */
export const BOARD_COLUMNS = Object.freeze(['todo', 'doing', 'waiting', 'done']);

/** The columns that may have a limit, and the highest (as the server takes them: server/db.js). */
export const LIMITED_COLUMNS = Object.freeze(['todo', 'doing', 'waiting']);
export const MAX_LIMIT = 99;

/** How many finished cards Done shows before «Show all»: the latest are what is worth seeing. */
export const DONE_SHOWN = 10;

/** A task's column: its status, or Pending for one the board doesn't know (a newer server's). */
export const columnOf = (task) => (BOARD_COLUMNS.includes(task?.status) ? task.status : 'todo');

/** A column's limit, read tolerantly (a copy kept on a device may be older): a number from 1 to 99, or null. */
export function limitOf(limits, status) {
  if (!LIMITED_COLUMNS.includes(status)) return null;
  const n = Number(limits?.[status]);
  return Number.isInteger(n) && n >= 1 && n <= MAX_LIMIT ? n : null;
}

/** Latest finished first; those without a date (finished before it was kept) after them, as they came. */
function byFinished(a, b) {
  const x = a.completed_at || '';
  const y = b.completed_at || '';
  if (x === y) return 0;
  return x > y ? -1 : 1;
}

/**
 * The board's columns, from the project's tasks in the order the list shows
 * them (that order is kept within each column) and its limits.
 *
 * @returns {{ status, cards, limit, over }[]} `over`: it holds more than its limit
 */
export function boardColumns(tasks, limits = {}) {
  const cards = (tasks || []).filter((task) => !task.has_children);
  return BOARD_COLUMNS.map((status) => {
    let mine = cards.filter((task) => columnOf(task) === status);
    if (status === 'done') mine = [...mine].sort(byFinished);
    const limit = limitOf(limits, status);
    return { status, cards: mine, limit, over: limit != null && mine.length > limit };
  });
}

/**
 * What dropping `task` on the column of `status` does: null when it can't be
 * moved at all (a phase), `{ ok: false, already: true }` where it already is,
 * and `{ ok: true, over }` otherwise, with `over` `{ n, limit }` when it would
 * leave that column above its limit. Going over is said, not stopped: the limit
 * is the team's agreement, and the board shows it broken in red until it is
 * kept again.
 */
export function dropVerdict(task, status, columns) {
  if (!task || task.has_children || !BOARD_COLUMNS.includes(status)) return null;
  if (columnOf(task) === status) return { ok: false, already: true };
  const column = columns.find((c) => c.status === status);
  const n = (column?.cards.length || 0) + 1;
  const over = column?.limit != null && n > column.limit ? { n, limit: column.limit } : null;
  return { ok: true, over };
}

/**
 * The limits with one changed: `limit` a number from 1 to 99 sets it, anything
 * else (null, empty) takes it away. The others stay as they were.
 */
export function withLimit(limits, status, limit) {
  const next = {};
  for (const s of LIMITED_COLUMNS) {
    const n = limitOf(limits, s);
    if (n != null) next[s] = n;
  }
  if (!LIMITED_COLUMNS.includes(status)) return next;
  const n = Number(limit);
  if (limit !== null && limit !== '' && Number.isInteger(n) && n >= 1 && n <= MAX_LIMIT) next[status] = n;
  else delete next[status];
  return next;
}

/**
 * The column a phone shows (one at a time): the one chosen, while it is a
 * column; otherwise In progress, where the work is, if anything is there, or
 * Pending.
 */
export function columnInView(chosen, columns) {
  if (BOARD_COLUMNS.includes(chosen)) return chosen;
  return columns.find((c) => c.status === 'doing')?.cards.length ? 'doing' : 'todo';
}
