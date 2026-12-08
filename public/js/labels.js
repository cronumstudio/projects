/**
 * The names people see, in a module of their own.
 *
 * It lives apart so that the list and the chart can use them without importing
 * each other: if these functions were in views.js, gantt.js would have to
 * import views.js, which in turn imports gantt.js, and the cycle would leave one
 * of the two half loaded.
 *
 * The texts are in the catalogs, under keys shared by the whole app; these are
 * only the ways in. Callers own any separator (" · ") they put around them.
 *
 * Nothing in it needs the app: a project's public page (shared-page.js) takes
 * from here the day a server's stamp falls on, as the trash does (dayOfStamp).
 */
import { t, shortDate } from '../suite/i18n.js';

/** The derived state of a task (done, overdue, at_risk…). */
export const stateLabel = (state) => t(`task.state.${state}`);

/** The stored status of a task (todo, doing, waiting, done). */
export const statusLabel = (status) => t(`task.status.${status}`);

/** The priority, or nothing at all when there is none. */
export const priorityLabel = (priority) =>
  (priority && priority !== 'none' ? t(`task.priority.${priority}`) : '');

/** How each kind of dependency reads, in the direction predecessor → successor. */
export const dependencyLabel = (type) => t(`dependency.type.${type}`);

/** The lag, in words ("2 days later"), or nothing when there is none. */
export const lagText = (days) => {
  if (!days) return '';
  return days > 0
    ? t('dependency.lagAfter', { n: days })
    : t('dependency.lagBefore', { n: -days });
};

/**
 * When the server wrote something —SQLite's "YYYY-MM-DD HH:MM:SS" in UTC, or ISO, both read by the
 * kit's instant()— as the day it was where the person is: "14 Mar", with the year when it isn't this
 * one; nothing for none. The trash says with it when something went, and the public page when the
 * project was finished or last updated: one way for both, where each had its own: the kit's
 * short date, as every module writes it.
 */
export const dayOfStamp = (stamp) => shortDate(stamp);
