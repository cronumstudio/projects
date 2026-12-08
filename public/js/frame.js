/**
 * The frame Projects is drawn in: the suite's (web kit, suite/shell.js), with
 * the sidebar for the views and the projects, the open view beside it and the
 * task open from it. What goes inside is Projects' own: the parts main.js
 * builds in its root (`data-part` nav, main and detail) and views.js.
 *
 * The sidebar's first line is the search, the kit's, the same in every module:
 * what it finds is a view of its own (store.js, search). Its foot is the kit's
 * too: the + that makes a project and the trash of the deleted ones.
 *
 * In Cronum Work's one-document shell the frame is drawn inside Projects'
 * window, embedded: the shell has the one rail of modules, the account and the
 * version notice, so the frame leaves them out (place.js).
 *
 * On a phone the sidebar is a drawer and the view and the task are two
 * screens, with the bar's back button between them; from 960 px the task
 * opens as a column on the right of the view, and the view takes the whole
 * width while none is open —the Gantt needs it—.
 *
 * On a computer the sidebar can also be folded away, for more width while
 * looking at the Gantt: the kit's, as in every app of the suite.
 *
 * The frame is built again when the language changes, so its own labels
 * follow: Projects' parts move into the new one, and the banners shown are
 * shown again in the new language (they are kept as functions that write
 * them).
 */
import { createShell } from '../suite/shell.js';
import { place } from './place.js';

/**
 * The app as the kit names it. The icon is a path of the app's, which the kit
 * puts at the base itself: / on its own, /projects/ as a module of a host.
 */
export const APP = { id: 'projects', name: 'Projects', icon: '/icons/favicon.svg?v=2' };

let shell = null;
/** id → () => a banner's options, asked for while there is no frame: shown in the next one. */
const waiting = new Map();
/** Called when the sidebar folds or unfolds: the Gantt works out its days from the width. */
let onResize = () => {};

export const frame = () => shell;

/**
 * Builds the frame (or builds it again) and moves Projects' parts into it.
 * @param {object} options
 * @param {Function} options.onSettings
 * @param {Function} options.onBack      from the task to the view: the head's ←, the kit's × and Escape
 * @param {Function} [options.onWidth]   the view's width changed (the sidebar folded)
 * @param {object} [options.search]      the sidebar's search, the kit's ({ label, onInput,
 *   onSubmit }), with the `text` typed in it so far: a frame built again keeps it
 * @param {object} [options.foot]        the sidebar's foot, the kit's ({ create, trash }): a new
 *   project, and the trash of the deleted ones
 */
export function buildFrame({ onSettings, onBack, onWidth, search = null, foot = null, onNew = null }) {
  const previous = shell;
  const screen = previous?.screen || 'list';
  const live = previous?.element.querySelector('.kit-live')?.dataset.state || 'closed';
  const taskOpen = previous?.element.hasAttribute('data-task') || false;
  // The banners on screen, written again in the new frame: the old one's, or those that waited for one.
  const kept = previous?.keptBanners?.() ?? new Map(waiting);
  waiting.clear();
  if (onWidth) onResize = onWidth;

  shell = createShell({
    panes: 'split',
    // From 960 px the task is a column on the view's right, only while one is open (kit.css).
    detail: 'column',
    app: APP,
    // No floating +: a task is added from the view's own bar. A project is made
    // at the sidebar's foot, the same in every module, with the trash beside it.
    foot,
    onSettings,
    onBack,
    onFold: () => onResize(),
    search,
    onNew,
    root: place.root,
    embedded: place.embedded,
    // Escape closes the open task as ← and × do (onBack): in Cronum Work only while Projects'
    // window is the one in front, as another window's Escape is its own.
    active: () => place.active,
  });
  shell.element.classList.add('projects-frame');
  shell.list.classList.add('projects-pane');
  shell.detail.classList.add('projects-pane');
  if (shell.search && search?.text) shell.search.value = search.text;

  shell.nav.append(place.part('nav'));
  shell.list.append(place.part('main'));
  shell.detail.append(place.part('detail'));

  // The old frame with its listeners on the page, not only its element: one per language changed
  // otherwise kept listening.
  if (previous?.destroy) previous.destroy();
  else previous?.element.remove();
  shell.setLive(live);
  shell.element.toggleAttribute('data-task', taskOpen);
  shell.setDetailOpen?.(taskOpen);
  if (screen === 'detail') shell.showDetail();

  for (const [id, options] of kept) shell.showBanner(id, options);
  return shell;
}

/**
 * The frame taken away whole, with its listeners and the banners it remembered: Projects
 * unmounted from its window (main.js), its parts with it.
 */
export function dropFrame() {
  if (shell?.destroy) shell.destroy();
  else shell?.element.remove();
  shell = null;
  waiting.clear();
  onResize = () => {};
}

/* --------------------------------- screens -------------------------------- */

/**
 * The task open, or none: on a phone its screen or the view's, from 960 px
 * the column on the right.
 */
export function showTaskScreen(open) {
  if (!shell) return;
  const was = shell.element.hasAttribute('data-task');
  shell.element.toggleAttribute('data-task', open);
  shell.setDetailOpen?.(open);
  if (open && shell.screen !== 'detail') shell.showDetail();
  if (!open && shell.screen === 'detail') shell.showList();
  // The column appearing or going changes the view's width, and the Gantt with it.
  if (was !== open) onResize();
}

/* --------------------------------- banners -------------------------------- */

/**
 * A banner under the header (offline, a new version), one per id: `options`
 * is a function that returns the kit's banner options, called again when the
 * language changes (the kit's frame keeps it, shell.js keptBanners). Showing the
 * same text again leaves the one on screen alone. Before there is a frame, it
 * waits for one.
 */
export function showBanner(id, options) {
  if (shell) shell.showBanner(id, options);
  else waiting.set(id, options);
}

export function hideBanner(id) {
  waiting.delete(id);
  shell?.hideBanner(id);
}
