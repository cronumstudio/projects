/**
 * A project's board (public/js/board-model.js, board.js): which column each task goes in, the
 * limits of work in progress and what dropping a card says; and that the view is wired where the
 * others are, with its texts in every language and its files in the worker's shell. The model is
 * checked without a browser; the server's side of the limits (the project's settings) is in the
 * smoke test.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BOARD_COLUMNS, boardColumns, columnOf, limitOf, dropVerdict, withLimit, columnInView, DONE_SHOWN,
} from '../public/js/board-model.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(join(root, ...parts), 'utf8');

const task = (id, status, extra = {}) => ({ id, status, has_children: false, title: `T${id}`, ...extra });

test('The columns are the four statuses, in the order work flows', () => {
  assert.deepEqual(BOARD_COLUMNS, ['todo', 'doing', 'waiting', 'done']);
  // The statuses the server takes (server/store.js): a new one would need its column.
  assert.match(read('server', 'store.js'), /export const STATUSES = \['todo', 'doing', 'waiting', 'done'\];/);
});

test('Each task without a breakdown is a card in its status\'s column, in the list\'s order; a phase is none', () => {
  const tasks = [
    task(1, 'todo', { has_children: true }),
    task(2, 'doing', { parent_id: 1 }),
    task(3, 'todo', { parent_id: 1 }),
    task(4, 'doing'),
    task(5, 'waiting'),
    task(6, 'mystery'),
  ];
  const columns = boardColumns(tasks);
  const ids = Object.fromEntries(columns.map((c) => [c.status, c.cards.map((x) => x.id)]));
  assert.deepEqual(ids, { todo: [3, 6], doing: [2, 4], waiting: [5], done: [] });
  assert.equal(columnOf({ status: 'mystery' }), 'todo', 'a status the board does not know goes to Pending');
});

test('Done shows the latest finished first, those without a date after them', () => {
  const tasks = [
    task(1, 'done', { completed_at: '2026-11-01 10:00:00' }),
    task(2, 'done', { completed_at: null }),
    task(3, 'done', { completed_at: '2026-11-09 08:00:00' }),
    task(4, 'done', { completed_at: '2026-11-05 12:00:00' }),
  ];
  const done = boardColumns(tasks).find((c) => c.status === 'done');
  assert.deepEqual(done.cards.map((x) => x.id), [3, 4, 1, 2]);
  assert.equal(DONE_SHOWN, 10);
});

test('A limit is a whole number from 1 to 99, for every column but Done; a column over it says so', () => {
  assert.equal(limitOf({ doing: 3 }, 'doing'), 3);
  assert.equal(limitOf({ doing: '4' }, 'doing'), 4, 'a copy may keep it as text');
  for (const bad of [0, -1, 100, 2.5, 'x', null, undefined]) assert.equal(limitOf({ doing: bad }, 'doing'), null, String(bad));
  assert.equal(limitOf({ done: 5 }, 'done'), null, 'Done has no limit');
  assert.equal(limitOf(null, 'doing'), null);

  const tasks = [task(1, 'doing'), task(2, 'doing'), task(3, 'doing'), task(4, 'waiting')];
  const columns = boardColumns(tasks, { doing: 2, waiting: 1 });
  const doing = columns.find((c) => c.status === 'doing');
  const waiting = columns.find((c) => c.status === 'waiting');
  assert.deepEqual([doing.limit, doing.over], [2, true]);
  assert.deepEqual([waiting.limit, waiting.over], [1, false], 'at its limit is not over it');
});

test('Dropping a card: to another column it goes, where it is it stays, and going over the limit is said, not stopped', () => {
  const tasks = [task(1, 'todo'), task(2, 'doing'), task(3, 'doing'), task(9, 'todo', { has_children: true })];
  const columns = boardColumns(tasks, { doing: 2 });
  assert.deepEqual(dropVerdict(tasks[0], 'todo', columns), { ok: false, already: true });
  assert.deepEqual(dropVerdict(tasks[0], 'doing', columns), { ok: true, over: { n: 3, limit: 2 } });
  assert.deepEqual(dropVerdict(tasks[0], 'waiting', columns), { ok: true, over: null });
  assert.deepEqual(dropVerdict(tasks[1], 'done', columns), { ok: true, over: null });
  assert.equal(dropVerdict(tasks[3], 'doing', columns), null, 'a phase is moved by its parts');
  assert.equal(dropVerdict(tasks[0], 'nowhere', columns), null);
  assert.equal(dropVerdict(null, 'doing', columns), null);
});

test('Setting a limit changes only that column, and empty takes it away', () => {
  assert.deepEqual(withLimit({ doing: 3 }, 'waiting', 2), { doing: 3, waiting: 2 });
  assert.deepEqual(withLimit({ doing: 3, waiting: 2 }, 'doing', null), { waiting: 2 });
  assert.deepEqual(withLimit({ doing: 3 }, 'doing', ''), {});
  assert.deepEqual(withLimit({ doing: 3, junk: 4, done: 1 }, 'todo', 5), { todo: 5, doing: 3 }, 'what is no limit is dropped');
  assert.deepEqual(withLimit({ doing: 3 }, 'done', 5), { doing: 3 }, 'Done takes none');
  assert.deepEqual(withLimit(undefined, 'doing', 120), {}, 'out of range is none');
});

test('A phone shows the column chosen, or In progress when it has cards, or Pending', () => {
  const busy = boardColumns([task(1, 'doing')]);
  const idle = boardColumns([task(1, 'todo')]);
  assert.equal(columnInView('waiting', idle), 'waiting');
  assert.equal(columnInView(undefined, busy), 'doing');
  assert.equal(columnInView(undefined, idle), 'todo');
  assert.equal(columnInView('gone', busy), 'doing');
});

test('The board is a view of a project, beside the list, with a card that is the list\'s row', () => {
  const views = read('public', 'js', 'views.js');
  assert.match(views, /\['list', 'project\.views\.list'\],\s*\['board', 'project\.views\.board'\],/);
  assert.match(views, /view === 'board'\) \{\s*renderBoard\(main, \{ card: \(task\) => taskRow\(task, \{ onBoard: true \}\) \}\);/);
  // A card moves by its status, never by a path of its own: the same change the detail's select makes.
  const board = read('public', 'js', 'board.js');
  assert.match(board, /setTaskStatus\(task\.id, status\)/);
  assert.doesNotMatch(board, /['"`]\/api/);
});

test('Every text of the board is in the five languages', () => {
  const keys = [
    'project.views.board', 'board.columns', 'board.count', 'board.countLimit', 'board.done.all',
    'board.done.latest', 'board.drag.already', 'board.drag.over', 'board.drag.to', 'board.empty',
    'board.limit.hint', 'board.limit.label', 'board.limit.none', 'board.limit.range',
    'board.limit.remove', 'board.limit.short', 'board.limit.title', 'board.over',
  ];
  for (const lang of ['en', 'es', 'fr', 'de', 'it']) {
    const catalog = JSON.parse(read('public', 'i18n', `${lang}.json`));
    for (const key of keys) assert.ok(catalog[key], `${lang}: ${key}`);
    const used = read('public', 'js', 'board.js').match(/t\('board\.[a-zA-Z.]+'/g).map((s) => s.slice(3, -1));
    for (const key of used) assert.ok(catalog[key], `${lang}: ${key} is used and missing`);
  }
});

test('The worker keeps the board\'s files in its shell', () => {
  const worker = read('public', 'sw.js');
  assert.match(worker, /'js\/board\.js'/);
  assert.match(worker, /'js\/board-model\.js'/);
  assert.ok(Number(/version: 'projects-v(\d+)'/.exec(worker)[1]) >= 22);
});
