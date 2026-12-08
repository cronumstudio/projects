/**
 * The database: the suite's handle (suite/db.js) —WAL, foreign keys,
 * transactions that nest, and app_meta for the installation's own settings—
 * opened by platform.js with Projects' migrations (migrations.js) and then
 * the suite's. What is Projects' own stays here: each project's settings.
 */
import { suite } from './platform.js';
import { inBatches, personId } from './suite/db.js';

const { database } = suite;
export const { db, all, get, run, tx } = database;

/* ---------------------------- project settings --------------------------- */

export const DEFAULT_PROJECT_SETTINGS = {
  // How many points behind the expected progress a task can go before it
  // counts as at risk.
  risk_margin: 30,
  // The board's limits (Kanban's "work in progress"): at most so many tasks at
  // once in a column, by the status it shows. Only the ones set are stored; a
  // column without one has no limit. Done has none: what is finished doesn't
  // hold anyone up.
  wip_limits: {},
};

/** The statuses whose column on the board can have a limit, and the highest one. */
export const WIP_STATUSES = Object.freeze(['todo', 'doing', 'waiting']);
export const MAX_WIP_LIMIT = 99;

/** The board's limits, valid: whole numbers from 1 to 99, only for the columns that take one. */
function normalizeWipLimits(raw) {
  const limits = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return limits;
  for (const status of WIP_STATUSES) {
    const n = Number(raw[status]);
    if (Number.isInteger(n) && n >= 1 && n <= MAX_WIP_LIMIT) limits[status] = n;
  }
  return limits;
}

/**
 * A project's settings, always whole and valid. What it doesn't know is left
 * out: the `mirror` switch of the Tasks mirror that was never built still sits
 * in the projects saved before 0.29.0, and is simply not read.
 */
export function normalizeProjectSettings(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { parsed = {}; }
  }
  if (!parsed || typeof parsed !== 'object') parsed = {};
  const margin = Number(parsed.risk_margin);
  return {
    risk_margin: Number.isInteger(margin) && margin >= 5 && margin <= 90
      ? margin : DEFAULT_PROJECT_SETTINGS.risk_margin,
    wip_limits: normalizeWipLimits(parsed.wip_limits),
  };
}

/* -------------------------------- users ---------------------------------- */

/**
 * A new account, through the suite's accounts (suite/accounts.js), which keep
 * their rules whoever calls: a valid username not taken, a password of the
 * suite's length. Without a password it signs in elsewhere (an identity
 * provider). The avatar colour is Projects' own.
 */
export function createUser({
  username, password = null, display_name: displayName, role = 'user', avatar_color: avatarColor = '#2564cf',
}) {
  return tx(() => {
    const user = suite.accounts.create({ username, displayName: displayName || username, password: password || null, role });
    run('UPDATE users SET avatar_color = ? WHERE id = ?', avatarColor, user.id);
    return get('SELECT * FROM users WHERE id = ?', user.id);
  });
}

/** An account's id as a query binds it (the suite's): what isn't one is 0, which no account has. */
export { personId };

/* --------------------------- many ids at once ---------------------------- */

/**
 * `query(marks, ids)` over the ids 500 at a time, the rows of every piece together, in order: the
 * suite's inBatches, every id as given. A write gives no rows, so the same serves a change of many
 * rows at once.
 */
export const inChunks = (ids, query) => inBatches(ids, query, { unique: false });

/**
 * What a query grouped by account answers of many at once (a host's /admin › Users): `query(marks,
 * ids)` over their ids (personId, each once) by 500, its rows by their `id` column. Two
 * statements for 501 accounts, never one per person.
 */
export const rowsByAccount = (userIds, query) => new Map(inBatches(userIds.map(personId), query).map((row) => [row.id, row]));
