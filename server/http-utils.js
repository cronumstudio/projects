import { MIN_YEAR, MAX_YEAR } from './dates.js';
import {
  HttpError, createRouter, sendJson, readJson,
  str, oneOf, badRequest, unauthorized, forbidden, notFound, conflict,
  color as hexColor, dateOnly, intInRange as optionalInt,
} from './suite/http.js';

/**
 * The suite's HTTP layer (suite/http.js): errors as codes (`{ error: code,
 * ...extra }`, which the browser turns into a sentence in the person's
 * language from its catalogs, and mcp.js into an English one for an
 * assistant), the router, the JSON reader (a JSON object, said so in
 * `Content-Type`) and the validators. What is Projects' own is here: the rule
 * for booleans, and the codes it answers for colours, dates and integers.
 *
 * `conflict` (409) is the change that arrives too late: someone touched that
 * after it was made.
 */
export {
  HttpError, createRouter, sendJson, readJson,
  str, oneOf, badRequest, unauthorized, forbidden, notFound, conflict,
};

/* ------------------------------ validation ------------------------------ */

/** What came, as a boolean: nothing (null, undefined) is false. */
export const bool = (value) => Boolean(value);

/** A colour as #rrggbb, lowercased (the suite's check), refused as `color_invalid`. */
export function color(value, fallback = '#2564cf', field = 'color') {
  return hexColor(value, { fallback, code: 'color_invalid', field });
}

/**
 * Accepts YYYY-MM-DD (or null). A full ISO timestamp is tolerated too, and cut to its day. A real day,
 * in years the Gantt can draw: 2026-02-31 and 2206-10-01 are refused, as `date_invalid` (the suite's check).
 */
export function dateOrNull(value, field = 'date') {
  return dateOnly(value, { field, code: 'date_invalid', minYear: MIN_YEAR, maxYear: MAX_YEAR });
}

/** A bounded integer: out of range is an error (`field_out_of_range`), not a silent clamp; no integer, `integer_invalid`. */
export function intInRange(value, options) {
  return optionalInt(value, { ...options, code: 'integer_invalid', range: 'field_out_of_range' });
}
