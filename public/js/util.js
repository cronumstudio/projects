/** Small utilities: DOM (the kit's), dates and notices. */
import { dateFormat, shortDate as kitShortDate } from '../suite/i18n.js';
import { dayKey } from '../suite/days.js';
import { el, append, clear } from '../suite/dom.js';
import { toast as kitToast, undoToast as kitUndoToast, field as kitField } from '../suite/ui.js';
import { celebrate as kitCelebrate } from '../suite/celebrate.js';
import { place } from './place.js';

/*
 * The DOM is the kit's (suite/dom.js): `el(tag, props, ...children)` with the text as `text`
 * (never innerHTML with the user's data), `style` as an object, and `append`, which skips the
 * gaps (`node.append(null)` would write "null").
 */
export { el, append, clear };

/**
 * What a row, a card or a bar is, as Cronum Work's links name it (`projects:task:41`, the
 * internal id, never the number shown; the same refs as server/cards.js): dropped on another
 * module's window, the shell links the two. Spread into el()'s attributes.
 */
export const itemRef = (kind, id, title) => ({ 'data-ref': `projects:${kind}:${id}`, 'data-title': title || '' });

/* --------------------------------- fields --------------------------------- */

/**
 * A field with its label above it: the kit's, with the note in a `small` under it. The label is
 * tied with `for`, never by wrapping the control (with a date input that opens the calendar and
 * closes it in the same gesture); over a group (a colour palette) it is the kit's span.
 */
export function field(label, control, note) {
  return kitField(label, control, note, { hintTag: 'small', groupLabel: true });
}

/* ---------------------------------- dates --------------------------------- */

/** Today as YYYY-MM-DD, in the browser's local time: the kit's day, as every module counts it. */
export function today() {
  return dayKey(new Date());
}

/** A YYYY-MM-DD date as a local Date, and whether it falls in the current year. */
function localDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return { date: new Date(y, m - 1, d), sameYear: y === new Date().getFullYear() };
}

/** "14 Mar" · "14 Mar 2027" when it is not the current year: the kit's, as every module writes it. */
export const shortDate = (iso) => kitShortDate(iso);

/**
 * "Mon 14 Sep". The weekday is not decoration: on the weeks or months scale a
 * column is several days, and while dragging you cannot tell which one you
 * landed on. The day's name is what tells you.
 */
export function dateWithWeekday(iso) {
  if (!iso) return '';
  const { date, sameYear } = localDate(iso);
  return dateFormat(sameYear
    ? { weekday: 'short', day: 'numeric', month: 'short' }
    : { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

/* --------------------------------- notices -------------------------------- */

/**
 * A short notice at the bottom, with *Undo* or *Retry* when it has one: the
 * suite's (web kit), so it looks and sits the same as in the sister apps.
 */
export const toast = (message, options = {}) => kitToast(message, options);

/**
 * Something just went to the trash, or a link was taken out: the kit's notice with Undo, its
 * words and its time the same in every module. `onUndo` puts it back.
 */
export const undoToast = (message, onUndo) => kitUndoToast(message, onUndo);

/**
 * A task or a project marked done: the suite's confetti and "ding", as the
 * person chose in Settings › Language and theme, the same in every module.
 * Out of a dialog, the confetti hangs in Projects' root.
 */
export const celebrate = (origin) => kitCelebrate(origin, { root: place.root });

/**
 * A label stuck to the pointer that says what will happen on dropping.
 *
 * The app's two drags use it —reorganising the tree and moving a bar of the
 * diagram— and that is why it lives here: they are different gestures, but the
 * question they answer is the same, "where will this land?", and answering it
 * in two different ways would be a gratuitous way to confuse.
 *
 * It does not go into the DOM until it is needed, and the chart creates it on
 * the first drag of a bar, not with every bar it draws.
 *
 * It moves with `transform`, and measures itself only when its text changed and
 * only when asked (`measure`, at the start of a frame, before anything is
 * written): measuring right after writing made the browser lay the page out
 * again on every move of the pointer.
 *
 * It hangs in Projects' root, and `position: fixed` is not always the screen's
 * there. On its own it is; in a window of Cronum Work it is the window's, whose
 * body has `contain: layout paint` and also cuts off whatever goes past it. The
 * pointer is in the screen's pixels, so the label landed as far from it as the
 * window is from the screen's corner (the rail and the head), and out of sight
 * with Projects in the window on the right. So when it goes onto the page it
 * measures where its corner landed and the box it can be seen in (the root's,
 * within the screen), and it is placed from those (noticeAt).
 */
export function floatingNotice() {
  const what = el('strong', { class: 'drag-notice__what' });
  const where = el('span', { class: 'drag-notice__where' });
  const node = el('div', { class: 'drag-notice', 'aria-hidden': 'true' }, what, where);
  // Its size as last measured; a guess until it has been on the page.
  let width = 200;
  let height = 40;
  let stale = true;
  // Where `translate(0, 0)` puts it on the screen, and the box it is seen in: measured as it arrives.
  let origin = { x: 0, y: 0 };
  let room = null;

  const arrive = () => {
    node.style.transform = 'none';
    const at = node.getBoundingClientRect();
    origin = { x: at.left, y: at.top };
    const box = place.root.getBoundingClientRect();
    room = {
      left: Math.max(0, box.left),
      top: Math.max(0, box.top),
      right: Math.min(window.innerWidth, box.right),
      bottom: Math.min(window.innerHeight, box.bottom),
    };
  };

  const moveTo = (ev) => {
    const at = noticeAt({ x: ev.clientX, y: ev.clientY }, { width, height }, room, origin);
    node.style.transform = `translate(${at.x}px, ${at.y}px)`;
  };

  return {
    /** Shows it next to the pointer. */
    show(ev, text, detail = '') {
      const arriving = !node.isConnected;
      if (arriving) { place.root.append(node); stale = true; }
      node.hidden = false;
      if (what.textContent !== text) { what.textContent = text; stale = true; }
      if (where.textContent !== detail) { where.textContent = detail; stale = true; }
      if (arriving) arrive();
      moveTo(ev);
    },
    /** Follows the pointer saying the same. */
    follow(ev) { if (node.isConnected && !node.hidden) moveTo(ev); },
    /** Measures itself if its text changed since: called before the frame writes anything. */
    measure() {
      if (!stale || !node.isConnected || node.hidden) return;
      width = node.offsetWidth || width;
      height = node.offsetHeight || height;
      stale = false;
    },
    /** Hides it without removing it: the drag goes on, but there is nothing to say. */
    hide() { node.hidden = true; },
    remove() { node.remove(); },
  };
}

/**
 * Where the label goes for the pointer at `pointer`: below it and to its right, kept 8 px inside
 * `room` (the box it can be seen in), as `translate` from `origin` (where its corner is when not
 * moved). All of them in the screen's pixels; without a room, the screen's.
 */
export function noticeAt(pointer, size, room = null, origin = { x: 0, y: 0 }) {
  const box = room || { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  const x = Math.max(box.left + 8, Math.min(pointer.x + 16, box.right - size.width - 8));
  const y = Math.max(box.top + 8, Math.min(pointer.y + 20, box.bottom - size.height - 8));
  return { x: Math.round(x - origin.x), y: Math.round(y - origin.y) };
}
