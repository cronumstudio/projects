/**
 * "Do it with Croc": a way into Croc, the game of Cronum Work (a module of its own, at `/croc/`),
 * from the details of a real task. It is one quiet row at the foot of the panel, never on the task's
 * row in a list.
 *
 * It only exists in Cronum Work, and only for whoever uses the Croc module: the host's answer of
 * its modules (the kit's `hostModules()`, the one the rail and the Linked row already share, so it
 * asks nothing more) says whether Croc is there and on for this person, and where it is and what
 * its icon is. Without it —an app on its own, a host without Croc, Croc turned off— there is no
 * row and nothing is requested.
 *
 * Pressing it opens Croc on the task (`<croc>?task=projects:<id>`) as the kit opens another
 * module's item: in a window of Work's shell (the page registry's `open`), or in the section of the
 * split view that shows Croc (`kit:open`); anywhere else it is a link, and the browser goes there.
 */
import { BASE, hostModules } from '../suite/base.js';
import { mountOf, openInWork, openBeside } from '../suite/links.js';
import { el } from '../suite/dom.js';
import { t } from '../suite/i18n.js';
import { isTempId } from './offline-model.js';

/** Where Croc is mounted in the host. */
export const CROC_MOUNT = 'croc';

/**
 * Whether the task is one to sit down and finish: open, with no parts of its own (a phase is not),
 * and one the server knows (a task made without a signal has no id to give Croc yet).
 */
export const crocTask = (task) => Boolean(task) && task.id != null && !isTempId(task.id)
  && task.status !== 'done' && !task.has_children;

/**
 * Croc as the host's answer of its modules shows it to this person: `{ path, icon }`, or null
 * when it isn't there or they turned it off.
 */
export function crocOf(answer) {
  const found = (answer?.modules || []).find((m) => m.mount === CROC_MOUNT && m.active);
  if (!found) return null;
  const path = typeof found.path === 'string' && found.path.startsWith('/') ? found.path : `/${CROC_MOUNT}/`;
  const icon = typeof found.icon === 'string' && found.icon ? found.icon : `${path}icons/favicon.svg`;
  return { path, icon };
}

/** Where the task is in Croc: `/croc/?task=projects:41`. */
export const crocAddress = (croc, task) => `${croc.path}?task=projects:${task.id}`;

/**
 * The row for a task's details: `{ element, ready }`, `element` hidden until the host says that
 * this person uses Croc (`ready` settles then); null where it never shows (an app on its own, a
 * task that isn't one to finish).
 *
 * @param {object} task
 * @param {object} [options]
 * @param {string} [options.base]     for tests: the page's base
 * @param {Function} [options.modules] for tests: the host's answer of its modules (`hostModules`)
 */
export function crocRow(task, { base = BASE, modules = hostModules } = {}) {
  const from = mountOf(base);   // null on its own: Projects asks the host nothing there
  if (!from || !crocTask(task)) return null;

  const icon = el('img', {
    class: 'detail__croc-icon', alt: '', width: '18', height: '18',
    onError: (ev) => { ev.currentTarget.hidden = true; },
  });
  const element = el('a', {
    class: 'kit-btn kit-btn--quiet detail__croc', hidden: true,
    onClick: (ev) => { if (!openInWork(ev, { from })) openBeside(ev); },
  }, icon, t('detail.doWithCroc'));

  const ready = Promise.resolve().then(() => modules()).then(({ answer } = {}) => {
    const croc = crocOf(answer);
    if (!croc) return;
    element.setAttribute('href', crocAddress(croc, task));
    icon.setAttribute('src', croc.icon);
    element.hidden = false;
  }, () => { /* no signal, no answer: no row */ });

  return { element, ready };
}
