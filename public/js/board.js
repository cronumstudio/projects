/**
 * A project's board: its tasks as cards in four columns, one per status
 * (Pending, In progress, Waiting, Done), the way Kanban shows work flowing from
 * left to right. Dropping a card on another column changes its status, as the
 * detail's «Status» does; that select is the way that needs no pointer (the
 * kit's drag.js: dragging is never the only way).
 *
 * Each column but Done can have a limit, the project's (Kanban's work in
 * progress): its count reads «3/3», and turns red when it holds more. Going over
 * is said while dragging and shown, never stopped. Whoever manages the project
 * sets it from the column's head.
 *
 * Wide, the four columns stand side by side; narrow (a phone, a narrow window
 * of Cronum Work) one shows at a time, under four buttons with each one's count,
 * which are also where a card is dropped to go to that column. What goes where
 * is board-model.js's; this file draws it. A card is the list's row, drawn by
 * views.js (`card`), so it opens, ticks and swipes as it does everywhere.
 */
import { el, field, celebrate } from './util.js';
import {
  state, notify, canEdit, canManage, mayEditTask, setTaskStatus, setWipLimits,
} from './store.js';
import { makeDraggable } from '../suite/drag.js';
import { formDialog, QUESTION_WIDTH } from '../suite/ui.js';
import { icon } from '../suite/icons.js';
import { t } from '../suite/i18n.js';
import { statusLabel } from './labels.js';
import { sameId } from './offline-model.js';
import {
  boardColumns, dropVerdict, withLimit, columnInView, LIMITED_COLUMNS, MAX_LIMIT, DONE_SHOWN,
} from './board-model.js';

/** Per project, while the app is open: the column a phone shows, and whether Done shows every card. */
const inView = new Map();
const allDone = new Set();

/** The column's count, «3» or «3/5» with a limit, and the same in words for whoever doesn't see it. */
function countOf(column) {
  const n = column.cards.length;
  const words = column.limit != null ? t('board.countLimit', { n, limit: column.limit }) : t('board.count', { n });
  return el('span', {
    class: 'board__count', title: words, 'aria-label': words,
    text: column.limit != null ? `${n}/${column.limit}` : String(n),
  });
}

/**
 * The project's board, appended to `main`. `card(task)` draws a task's card
 * (views.js, taskRow): it carries `data-id`.
 */
export function renderBoard(main, { card }) {
  const project = state.project;
  const key = String(project.id);
  const columns = boardColumns(state.tasks, project.settings?.wip_limits);
  const showing = columnInView(inView.get(key), columns);
  const board = el('div', { class: 'board', dataset: { column: showing } });

  const buttons = columns.map((column) => el('button', {
    type: 'button',
    class: `board__tab board__tab--${column.status}${column.over ? ' is-over' : ''}`,
    'aria-pressed': String(column.status === showing),
    dataset: { boardStatus: column.status },
    onClick: () => {
      inView.set(key, column.status);
      board.dataset.column = column.status;
      for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.boardStatus === column.status));
    },
  },
  el('span', { class: 'board__tab-name', text: statusLabel(column.status) }),
  countOf(column)));

  board.append(
    el('div', { class: 'board__tabs', role: 'group', 'aria-label': t('board.columns') }, buttons),
    ...columns.map((column) => columnOf(project, column, card)));

  connectBoardDrag(board, columns);
  main.append(el('div', { class: 'board-frame' }, board));
}

/** One column: its head (name, count, limit), what goes over it, and its cards. */
function columnOf(project, column, card) {
  const key = String(project.id);
  const name = statusLabel(column.status);
  const isDone = column.status === 'done';
  const folded = isDone && column.cards.length > DONE_SHOWN && !allDone.has(key);
  const cards = folded ? column.cards.slice(0, DONE_SHOWN) : column.cards;

  const head = el('header', { class: 'board__head' },
    el('h3', { class: 'board__name', text: name }),
    countOf(column),
    canManage() && LIMITED_COLUMNS.includes(column.status) ? el('button', {
      type: 'button',
      class: 'kit-icon-btn kit-icon-btn--small board__limit',
      title: t('board.limit.title', { column: name }),
      'aria-label': t('board.limit.title', { column: name }),
      onClick: () => limitDialog(project, column),
    },
    icon('sliders'),
    // Its words, where only one column shows (a phone has no tooltip): what the limit is now.
    el('span', {
      class: 'board__limit-text',
      text: column.limit != null ? t('board.limit.short', { limit: column.limit }) : t('board.limit.none'),
    })) : null);

  const list = el('ul', { class: 'tasks board__cards' },
    cards.length ? cards.map((task) => card(task)) : el('li', { class: 'board__empty', text: t('board.empty') }));

  const more = isDone && column.cards.length > DONE_SHOWN ? el('button', {
    type: 'button',
    class: 'kit-btn kit-btn--quiet kit-btn--small board__more',
    text: folded ? t('board.done.all', { n: column.cards.length }) : t('board.done.latest'),
    onClick: () => {
      if (folded) allDone.add(key);
      else allDone.delete(key);
      notify('main');
    },
  }) : null;

  return el('section', {
    class: `board__column board__column--${column.status}${column.over ? ' is-over' : ''}`,
    'aria-label': name,
    dataset: { boardStatus: column.status },
  },
  head,
  column.over ? el('p', { class: 'board__over', text: t('board.over', { n: column.cards.length, limit: column.limit }) }) : null,
  list,
  more);
}

/** A card picked up and dropped on a column, or on its button on a phone: to that status. */
function connectBoardDrag(board, columns) {
  if (!canEdit()) return;
  const taskOf = (row) => state.tasks.find((task) => sameId(task.id, row.dataset.id)) || null;
  makeDraggable(board, {
    items: '.task[data-id]',
    targets: '[data-board-status]',
    canDrag: (row) => {
      const task = taskOf(row);
      return Boolean(task && !task.has_children && mayEditTask(task));
    },
    label: (row) => taskOf(row)?.title || '',
    check: (row, place) => {
      const status = place.dataset.boardStatus;
      const verdict = dropVerdict(taskOf(row), status, columns);
      if (!verdict) return null;
      const column = statusLabel(status);
      if (!verdict.ok) return { ok: false, text: t('board.drag.already', { column }) };
      return {
        ok: true,
        text: t('board.drag.to', { column }),
        detail: verdict.over ? t('board.drag.over', verdict.over) : null,
      };
    },
    onDrop: (row, place) => {
      const task = taskOf(row);
      const status = place.dataset.boardStatus;
      if (!task || !dropVerdict(task, status, columns)?.ok) return;
      if (status === 'done') celebrate(row.querySelector('.kit-round-check') || row);
      setTaskStatus(task.id, status);
    },
  });
}

/** A column's limit: a number from 1 to 99, or none. */
function limitDialog(project, column) {
  const name = statusLabel(column.status);
  const input = el('input', {
    type: 'number', min: '1', max: String(MAX_LIMIT), step: '1', inputmode: 'numeric',
    placeholder: t('board.limit.none'),
  });
  input.value = column.limit != null ? String(column.limit) : '';
  const save = (limit) => setWipLimits(project.id, withLimit(project.settings?.wip_limits, column.status, limit));

  const actions = [{ label: t('kit.cancel') }];
  if (column.limit != null) actions.push({ label: t('board.limit.remove'), onClick: () => save(null) });
  actions.push({ label: t('kit.save'), primary: true, submit: true });

  formDialog({
    title: t('board.limit.title', { column: name }),
    width: QUESTION_WIDTH,
    content: [
      el('p', { class: 'kit-hint', text: t('board.limit.hint') }),
      field(t('board.limit.label'), input),
    ],
    actions,
    onSubmit: async () => {
      const raw = input.value.trim();
      const n = Number(raw);
      if (raw && !(Number.isInteger(n) && n >= 1 && n <= MAX_LIMIT)) throw new Error(t('board.limit.range', { max: MAX_LIMIT }));
      await save(raw ? n : null);
    },
  });
  input.focus();
}
