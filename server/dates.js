/**
 * Date arithmetic, in calendar days.
 *
 * Everything is computed at noon UTC on purpose: that way no clock change and
 * no time zone can move a day out of place when adding or subtracting.
 */
import { todayFor } from './suite/time.js';
import { isoDate } from './suite/http.js';

/**
 * The instant of a day at noon UTC, remembered: deriving a project reads the same few dates
 * thousands of times, and parsing them again each time was a good part of its cost. The
 * memory is emptied when it grows past what any set of plans would use.
 */
const noons = new Map();
function noonOf(iso) {
  let ms = noons.get(iso);
  if (ms === undefined) {
    ms = Date.parse(`${iso}T12:00:00Z`);
    if (noons.size >= 20000) noons.clear();
    noons.set(iso, ms);
  }
  return ms;
}

const toDate = (iso) => new Date(noonOf(iso));
const toIso = (d) => d.toISOString().slice(0, 10);

/** The years a task may sit in: far enough for any plan, close enough for the Gantt to draw. */
export const MIN_YEAR = 1900;
export const MAX_YEAR = 2200;

/**
 * True for a real calendar day written YYYY-MM-DD, in the years the app draws:
 * 2026-13-01 and 2027-02-31 are not days (a round trip through Date.UTC would
 * move them to another one), and neither is a year no schedule means. It is the
 * suite's check (isoDate), on the text exactly as it is written.
 */
export function isCalendarDate(iso) {
  return typeof iso === 'string' && isoDate(iso, { minYear: MIN_YEAR, maxYear: MAX_YEAR }) === iso;
}

/**
 * Today (or today + n days) as YYYY-MM-DD, where the person asking is: the zone the
 * suite runs the request or tool call in (suite-core time.js), or the server's for
 * what runs on its own (the daily summary, the sweeps).
 */
export const todayStr = (offset = 0) => todayFor(null, offset);

/** Calendar days between two YYYY-MM-DD dates (b − a). */
export const daysBetween = (a, b) => Math.round((noonOf(b) - noonOf(a)) / 86400000);

export function addDays(iso, days) {
  const d = toDate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return toIso(d);
}

/** Duration in calendar days, counting the first and the last. */
export const durationDays = (start, end) => (start && end ? daysBetween(start, end) + 1 : null);

/* ---------------------------- the three parameters ------------------------ */

/**
 * Resolves start, end and duration from whichever two are set.
 *
 * Of the three fields, at most two are stored: the ones that are there rule and
 * the third comes from them. Which fields are filled in is therefore the
 * anchor, and that is why no column is needed to say which one rules —a column
 * like that can contradict the data, and then you have to decide whom to
 * believe—.
 *
 * With only the duration nothing can be resolved here: the task is marked as
 * floating and the scheduler places it, since it does know about dependencies.
 *
 * @returns {{start_date, end_date, duration, floating}}
 */
export function resolveSpan(task) {
  const dur = Number.isInteger(task.duration_days) && task.duration_days > 0
    ? task.duration_days : null;

  if (task.is_milestone) {
    // A milestone doesn't last: it takes one day, whichever it was given.
    const day = task.start_date || task.end_date || null;
    return { start_date: day, end_date: day, duration: day ? 1 : null, floating: !day && Boolean(dur) };
  }
  if (task.start_date && task.end_date) {
    return {
      start_date: task.start_date,
      end_date: task.end_date,
      duration: durationDays(task.start_date, task.end_date),
      floating: false,
    };
  }
  if (task.start_date && dur) {
    return {
      start_date: task.start_date,
      end_date: addDays(task.start_date, dur - 1),
      duration: dur,
      floating: false,
    };
  }
  if (task.end_date && dur) {
    return {
      start_date: addDays(task.end_date, -(dur - 1)),
      end_date: task.end_date,
      duration: dur,
      floating: false,
    };
  }
  if (dur) {
    return { start_date: null, end_date: null, duration: dur, floating: true };
  }
  // A single loose date, or none: it stays as it is.
  return {
    start_date: task.start_date || null,
    end_date: task.end_date || null,
    duration: durationDays(task.start_date, task.end_date),
    floating: false,
  };
}

/**
 * For scheduling it pays to number the days and treat the end as open: a task
 * that goes from day S to day F (both included) takes the interval [S, F+1).
 *
 * It is not a whim. With an open end, the four kinds of dependency are all
 * written the same way —`X_successor >= Y_predecessor + lag`— instead of
 * dragging a loose "+1" into some and not others, which is exactly where
 * off-by-one-day errors slip in.
 */
export const EPOCH = '2000-01-01';

export const toDayNumber = (iso) => daysBetween(EPOCH, iso);
export const fromDayNumber = (day) => addDays(EPOCH, day);

/** { start, end } of a task, with the end open. */
export const toInterval = (task) => ({
  start: toDayNumber(task.start_date),
  end: toDayNumber(task.end_date) + 1,
});
