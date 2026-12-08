/**
 * Projects' schema as numbered migrations (suite/migrate.js): each one runs
 * once, in order, in its own transaction, and is recorded in schema_migrations.
 * The suite's own tables come after them (suite/schema.js, run by platform.js):
 * they bring sessions, users and the MCP tokens to the suite's shape.
 *
 * Number 1 is the schema as it had grown until then —tables created if
 * missing, columns added if missing—: idempotent, so an existing database
 * passes through it untouched and a new one is created whole. Every later
 * change is a new number; one that has been applied is never edited.
 */
import { ensureColumn } from './suite/migrate.js';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** A JSON column as an object, or null when it isn't one (such rows are left as they are). */
function parseObject(text) {
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** An object with some keys renamed in place, keeping their order; a key already there in English wins. */
function renameKeys(object, names) {
  const out = {};
  for (const [key, value] of Object.entries(object)) {
    const renamed = names[key];
    if (!renamed) out[key] = value;
    else if (!(renamed in object)) out[renamed] = value;
  }
  return out;
}

/** Old values of users.prefs and the English ones that replace them. */
const PREF_VALUES = {
  gantt_zoom: { dia: 'day', semana: 'week', mes: 'month' },
  default_view: { siguientes: 'next' },
};

export const MIGRATIONS = [
  {
    version: 1,
    name: 'baseline',
    up(d) {
      d.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  -- May be NULL: accounts created by the identity bridge sign in with the
  -- other application and have no password of their own until they set one.
  password_hash TEXT,
  avatar_color  TEXT NOT NULL DEFAULT '#2564cf',
  role          TEXT NOT NULL DEFAULT 'user',
  theme         TEXT NOT NULL DEFAULT 'system',
  prefs         TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

-- Tokens of the MCP connector: one per client (Claude, ChatGPT…), revocable
-- one by one. Only the hash is kept: the app can never show them again.
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  prefix       TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_user   ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_tokens(user_id);

-- Settings of the installation, not of anyone in particular. Today it only
-- keeps the session secret when it doesn't come from the environment: that is
-- what lets a new install start on its own without a secret written in the
-- code, which anyone reading the repository would know.
CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);
      d.exec(`
CREATE TABLE IF NOT EXISTS projects (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT,
  color       TEXT NOT NULL DEFAULT '#0e7c86',
  icon        TEXT NOT NULL DEFAULT '📁',
  status      TEXT NOT NULL DEFAULT 'active',   -- active | paused | done | archived
  start_date  TEXT,
  end_date    TEXT,                             -- target delivery date
  sort_order  INTEGER NOT NULL DEFAULT 0,
  settings    TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Who takes part in a project and with what role. The owner also has a row
-- here, so that a single query answers "which projects do I see?".
CREATE TABLE IF NOT EXISTS project_members (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  role       TEXT NOT NULL DEFAULT 'member',    -- owner | manager | member | viewer
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, user_id)
);

-- A single table for phases, tasks and breakdown: what tells them apart is
-- parent_id and whether they have dates of their own. A child without dates is
-- a checkbox; a child with dates is one more bar in the chart.
CREATE TABLE IF NOT EXISTS tasks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id    INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  notes        TEXT,
  status       TEXT NOT NULL DEFAULT 'todo',    -- todo | doing | waiting | done
  -- Of these three, at most TWO are set at a time: the ones that are set rule
  -- and the third is computed. Which fields are filled in is therefore the
  -- anchor; no column is needed to say so.
  --   start + end        → the duration is deduced
  --   start + duration   → the end is deduced
  --   end   + duration   → the start is deduced
  --   duration only      → the scheduler places it (after its predecessor, or
  --                        floating on today if it has none)
  start_date    TEXT,
  end_date      TEXT,                           -- inclusive
  duration_days INTEGER,
  progress     INTEGER NOT NULL DEFAULT 0,      -- 0-100, by hand on leaves
  priority     TEXT NOT NULL DEFAULT 'none',    -- none | low | medium | high | urgent
  assignee_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  is_milestone INTEGER NOT NULL DEFAULT 0,      -- milestone: one day, no duration
  dates_locked INTEGER NOT NULL DEFAULT 0,      -- phase with its own window, not inherited
  sort_order   INTEGER NOT NULL DEFAULT 0,
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  completed_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The four classic kinds are stored from the start even though the interface
-- of the first version only offers to create "finish → start": they are ten
-- lines of arithmetic, and not storing them would mean migrating data later.
CREATE TABLE IF NOT EXISTS dependencies (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  predecessor_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  successor_id   INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  type           TEXT NOT NULL DEFAULT 'FS',    -- FS | SS | FF | SF
  lag_days       INTEGER NOT NULL DEFAULT 0,    -- negative = lead
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (predecessor_id, successor_id)
);

CREATE INDEX IF NOT EXISTS idx_projects_owner  ON projects(owner_id);
CREATE INDEX IF NOT EXISTS idx_members_user    ON project_members(user_id);
CREATE INDEX IF NOT EXISTS idx_tasks_project   ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_parent    ON tasks(parent_id);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee  ON tasks(assignee_id);
CREATE INDEX IF NOT EXISTS idx_tasks_end       ON tasks(end_date);
CREATE INDEX IF NOT EXISTS idx_deps_pred       ON dependencies(predecessor_id);
CREATE INDEX IF NOT EXISTS idx_deps_succ       ON dependencies(successor_id);
`);
      // duration_days: for databases from before the duration was a field of
      // its own. It stays NULL, and those tasks keep deducing it from dates.
      ensureColumn(d, 'tasks', 'duration_days', 'duration_days INTEGER');
      // Projects' own column of the accounts, when `users` was already there
      // without it: in a host (suite-core host.js) the suite's migrations run
      // first and make the table in the suite's shape, so CREATE TABLE IF NOT
      // EXISTS above finds it and adds nothing. Added in 0.30.0, and nothing
      // for any database Projects made on its own: they all have the column,
      // from the table above, and had applied this migration long before.
      ensureColumn(d, 'users', 'avatar_color', "avatar_color TEXT NOT NULL DEFAULT '#2564cf'");
    },
  },
  {
    version: 2,
    name: 'attachments-and-notices',
    up(d) {
      d.exec(`
-- Photos and PDFs on a task. The file is the suite's (suite/uploads.js, under
-- DATA_DIR/uploads/<user>/); this row links it to its task, and the task's
-- project decides who may see it, never the folder.
CREATE TABLE task_files (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  -- Who uploaded it. If that account goes, the file stays: it documents the task.
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  path       TEXT NOT NULL UNIQUE,     -- relative to DATA_DIR/uploads
  name       TEXT NOT NULL,            -- the original name, for downloading it
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_task_files_task ON task_files(task_id);

-- Notices already sent that must not be sent twice: the daily summary of each
-- person (kind 'summary', one per day), whatever restarts in between.
CREATE TABLE notice_log (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL,
  day     TEXT NOT NULL,              -- YYYY-MM-DD, the install's local day
  sent_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, kind, day)
);
`);
    },
  },
  {
    version: 3,
    name: 'english-settings-and-prefs',
    /**
     * The app moved from Spanish to English, and two things that were stored
     * in Spanish move with it: the keys of projects.settings (espejo →
     * mirror, margen_riesgo → risk_margin, values kept) and two values of
     * users.prefs (gantt_zoom dia/semana/mes → day/week/month, default_view
     * siguientes → next). Every other key stays as it is, and a row that isn't
     * a JSON object is left untouched. Running it again changes nothing.
     *
     * The readers stay tolerant anyway (normalizeProjectSettings in db.js,
     * normalizePrefs in api.js): copies exported before this still bring the
     * old names.
     */
    up(d) {
      for (const row of d.all('SELECT id, settings FROM projects')) {
        const settings = parseObject(row.settings);
        if (!settings || !('espejo' in settings || 'margen_riesgo' in settings)) continue;
        const renamed = renameKeys(settings, { espejo: 'mirror', margen_riesgo: 'risk_margin' });
        d.run('UPDATE projects SET settings = ? WHERE id = ?', JSON.stringify(renamed), row.id);
      }
      for (const row of d.all('SELECT id, prefs FROM users')) {
        const prefs = parseObject(row.prefs);
        if (!prefs) continue;
        let changed = false;
        for (const [key, values] of Object.entries(PREF_VALUES)) {
          if (typeof prefs[key] === 'string' && Object.hasOwn(values, prefs[key])) {
            prefs[key] = values[prefs[key]];
            changed = true;
          }
        }
        if (changed) d.run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify(prefs), row.id);
      }
    },
  },
  {
    version: 4,
    name: 'project-finished-at',
    /**
     * When a project was finished or archived, and when its owner was told it
     * would be deleted: on a plan that keeps finished projects a while
     * (retention.days) they go that many days later, never before a week's
     * notice (store.js, sweep). The ones already finished count from now, so
     * none goes at once for want of a date.
     */
    up(d) {
      const columns = d.columnsOf('projects');
      if (!columns.includes('finished_at')) d.exec('ALTER TABLE projects ADD COLUMN finished_at TEXT');
      if (!columns.includes('warned_at')) d.exec('ALTER TABLE projects ADD COLUMN warned_at TEXT');
      d.run("UPDATE projects SET finished_at = ? WHERE status IN ('done', 'archived') AND finished_at IS NULL",
        new Date().toISOString());
    },
  },
  {
    version: 5,
    name: 'projects-own-tables',
    up(d) {
      // In Cronum Work every module shares one database, where Tasks has
      // tables called tasks and task_files and Next one called projects, and
      // each module's first migration creates them under those names before
      // its last renames them: Projects' go by their own names, so that the
      // modules can be set up in any order. SQLite renames them with their
      // indexes and moves every reference to them along (members,
      // dependencies, a task's parent, a file's task).
      d.exec('ALTER TABLE projects RENAME TO projects_projects');
      d.exec('ALTER TABLE tasks RENAME TO projects_tasks');
      d.exec('ALTER TABLE task_files RENAME TO projects_task_files');
    },
  },
  {
    version: 6,
    name: 'member-offers',
    /**
     * Adding someone to a project becomes an offer they accept or decline, as
     * a shared list is in Tasks and a shared notebook in Notes: until then the
     * project is not theirs to see, and nothing of it reaches them or their
     * assistant. `invited_by` is who made the offer, for the person to know
     * where it comes from (the owner when it is empty).
     *
     * The offers have a table of their own, and accepting one moves it into
     * project_members (store.js, offers). So every query of a team keeps
     * meaning the people who said yes, with nothing to filter, and a copy of
     * someone's data (portable.js), which carries and counts project_members,
     * doesn't carry nor count the offers: otherwise the manifest of whoever
     * offered a place by email would tell whether that address has an
     * account. Everyone already in a team stays where they are, in it.
     */
    up(d) {
      d.exec(`
CREATE TABLE IF NOT EXISTS projects_offers (
  project_id INTEGER NOT NULL REFERENCES projects_projects(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id)             ON DELETE CASCADE,
  role       TEXT NOT NULL DEFAULT 'member',  -- manager | member | viewer
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_offers_user ON projects_offers(user_id);
`);
    },
  },
  {
    version: 7,
    name: 'dependencies-by-project',
    /**
     * Every read of a project's schedule asks for its dependencies by project, and the
     * table only had indexes by predecessor and by successor: each read went through the
     * dependencies of every project of the install (in Cronum Work, of every account).
     */
    up(d) {
      d.exec('CREATE INDEX IF NOT EXISTS idx_deps_project ON dependencies(project_id)');
    },
  },
  {
    version: 8,
    name: 'address-offers',
    /**
     * A place offered by email to an address nobody has an account with waits under that
     * address, as Tasks' lists and Notes' notebooks do: whoever signs up with it later, once it
     * is confirmed, finds the offer to accept or decline (store.js claimAddressOffers). Like an
     * offer to an account found by an email, it doesn't show to whoever offered it, so nothing
     * tells whether the address has an account.
     */
    up(d) {
      d.exec(`
CREATE TABLE IF NOT EXISTS projects_address_offers (
  id         INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects_projects(id) ON DELETE CASCADE,
  email      TEXT NOT NULL COLLATE NOCASE,
  role       TEXT NOT NULL DEFAULT 'member',  -- manager | member | viewer
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, email)
);
CREATE INDEX IF NOT EXISTS idx_projects_address_offers_email ON projects_address_offers(email);
`);
    },
  },
  {
    version: 9,
    name: 'public-link',
    /**
     * A project's public page (public-page.js): whoever has the link sees it, read only, without
     * an account, as Next's projects have it. The token is the link and NULL is no page; turned
     * off and on again, it is a new one. Unique while it is on, so a link opens one project only.
     */
    up(d) {
      ensureColumn(d, 'projects_projects', 'public_token', 'public_token TEXT');
      ensureColumn(d, 'projects_projects', 'public_since', 'public_since TEXT');
      d.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_projects_public ON projects_projects(public_token) WHERE public_token IS NOT NULL');
    },
  },
  {
    version: 10,
    name: 'out-of-range-values',
    /**
     * What no schedule means, written before the checks of 0.80 or by an imported copy: an
     * impossible day (2026-13-01, 2027-02-31, +010514-05) or one outside 1900–2200 goes, a
     * duration goes back to 1–3650 days, a progress to 0–100, a lag to a year at most and an
     * unknown type of dependency to FS. One such value left its whole project unreadable, and
     * with it the daily summary of the install. SQLite's date() gives back the same text only
     * for a real day written YYYY-MM-DD.
     */
    up(d) {
      const bad = (column) => `${column} IS NOT NULL AND (date(${column}) IS NOT ${column}
        OR ${column} < '1900-01-01' OR ${column} > '2200-12-31')`;
      d.exec(`
UPDATE projects_tasks SET start_date = NULL WHERE ${bad('start_date')};
UPDATE projects_tasks SET end_date = NULL WHERE ${bad('end_date')};
UPDATE projects_projects SET start_date = NULL WHERE ${bad('start_date')};
UPDATE projects_projects SET end_date = NULL WHERE ${bad('end_date')};
UPDATE projects_tasks SET duration_days = MIN(3650, MAX(1, duration_days))
  WHERE duration_days IS NOT NULL AND (duration_days < 1 OR duration_days > 3650);
UPDATE projects_tasks SET progress = MIN(100, MAX(0, COALESCE(progress, 0)))
  WHERE progress IS NULL OR progress < 0 OR progress > 100;
UPDATE dependencies SET lag_days = MIN(365, MAX(-365, lag_days)) WHERE lag_days < -365 OR lag_days > 365;
UPDATE dependencies SET type = 'FS' WHERE type NOT IN ('FS', 'SS', 'FF', 'SF');
`);
    },
  },
  {
    version: 11,
    name: 'trash',
    /**
     * A project's trash (store.js, trash): deleting a task, a phase or a file stops being final.
     * A task thrown away keeps its row with when and by whom, and `trash_root` says which deletion
     * took it — itself, or the phase it was inside —, so restoring that phase brings back what went
     * with it and not what had been thrown away apart before. A file has its own when and by whom;
     * a dependency of something in the trash waits hidden with `deleted_at`, and comes back with it
     * if it still fits. Every read asks for `deleted_at IS NULL`; the indexes keep that cheap.
     */
    up(d) {
      ensureColumn(d, 'projects_tasks', 'deleted_at', 'deleted_at TEXT');
      ensureColumn(d, 'projects_tasks', 'deleted_by', 'deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
      ensureColumn(d, 'projects_tasks', 'trash_root', 'trash_root INTEGER');
      ensureColumn(d, 'projects_task_files', 'deleted_at', 'deleted_at TEXT');
      ensureColumn(d, 'projects_task_files', 'deleted_by', 'deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
      ensureColumn(d, 'dependencies', 'deleted_at', 'deleted_at TEXT');
      d.exec(`
CREATE INDEX IF NOT EXISTS idx_projects_tasks_trash ON projects_tasks(project_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_tasks_trash_root ON projects_tasks(trash_root) WHERE trash_root IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_task_files_trash ON projects_task_files(deleted_at) WHERE deleted_at IS NOT NULL;
`);
    },
  },
  {
    version: 12,
    name: 'projects-in-the-trash',
    /**
     * Deleting a project stops being final (store.js, a project in the trash): it keeps its row
     * with when and by whom, and its live tasks the same date with no `trash_root`, so they aren't
     * entries of its own trash and restoring it brings back exactly those.
     */
    up(d) {
      ensureColumn(d, 'projects_projects', 'deleted_at', 'deleted_at TEXT');
      ensureColumn(d, 'projects_projects', 'deleted_by', 'deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
      d.exec('CREATE INDEX IF NOT EXISTS idx_projects_projects_trash ON projects_projects(owner_id, deleted_at) WHERE deleted_at IS NOT NULL');
    },
  },
  {
    version: 13,
    name: 'indexes-by-person',
    /**
     * Columns that name a person, without an index: what someone keeps in files (attachments.js
     * storageOf, the plan's usage) read every account's files, and deleting an account checked each
     * of these keys by reading its whole table, every account's tasks three times. Who made,
     * last changed or threw away something is NULL in most rows of the
     * trash columns and empty when that person goes (ON DELETE SET NULL): partial indexes, only the
     * rows that name someone. Names with the module's prefix: an index name is one in the whole
     * database of Cronum Work.
     */
    up(d) {
      d.exec(`
CREATE INDEX IF NOT EXISTS idx_projects_task_files_user ON projects_task_files(user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_task_files_deleted_by ON projects_task_files(deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_tasks_created_by ON projects_tasks(created_by) WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_tasks_updated_by ON projects_tasks(updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_tasks_deleted_by ON projects_tasks(deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_projects_deleted_by ON projects_projects(deleted_by) WHERE deleted_by IS NOT NULL;
`);
    },
  },
  {
    version: 14,
    name: 'task-completed-by',
    /**
     * Who finished a task (store.js updateTask), kept apart from who changed it last: the daily
     * summary's «Done today» (day.js) credited whoever touched a done task later, as shifting its
     * phase. Set when it becomes done, cleared when it is reopened. A
     * task done before this keeps who changed it last, the best guess there is, so a later change
     * no longer moves it.
     */
    up(d) {
      ensureColumn(d, 'projects_tasks', 'completed_by', 'completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
      d.exec("UPDATE projects_tasks SET completed_by = updated_by WHERE status = 'done' AND completed_by IS NULL");
      // Deleting an account empties it (ON DELETE SET NULL): found by an index, as the others of 13.
      d.exec('CREATE INDEX IF NOT EXISTS idx_projects_tasks_completed_by ON projects_tasks(completed_by) WHERE completed_by IS NOT NULL');
    },
  },
  {
    version: 15,
    name: 'project-owner-since',
    /**
     * Since when a project is its owner's, once it passed to them from someone who left
     * (store.js handOverSharedProjects, suite-core ownership.handOver): the sweeps of its trash
     * and of finished projects count the days of the heir's plan from then, as Notes counts a
     * notebook's (owner_since), so whatever an owner with a plan that keeps more had there isn't
     * lost at once. Empty: it was always theirs.
     */
    up(d) {
      ensureColumn(d, 'projects_projects', 'owner_since', 'owner_since TEXT');
    },
  },
  {
    version: 16,
    name: 'sidebar-order',
    /**
     * The order of the sidebar's projects, each person's own: they are put in order by dragging them, as Next's are. A project shared
     * with someone keeps its owner's order for the owner and theirs for them, so a row per person
     * and project, not a column of the project. A project with no row (a new one, one just
     * accepted) goes after the ones put in order, by `sort_order` as before. Named after the module
     * (suite-core CONVENTIONS.md §9) and in portable.js.
     */
    up(d) {
      d.exec(`
CREATE TABLE IF NOT EXISTS projects_sidebar_order (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects_projects(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  PRIMARY KEY (user_id, project_id)
);
CREATE INDEX IF NOT EXISTS idx_projects_sidebar_order_project ON projects_sidebar_order(project_id);
`);
    },
  },
  {
    version: 17,
    name: 'offers-picked-by-id',
    /**
     * Whether a place offered to an account was made by picking the person (1: by id, someone one
     * already shares a project with) or by typing an address (0), as Tasks', Notes' and Next's
     * offers say it (suite-core sharing.js `byId`). Picked, it shows by name even with a place
     * offered to the same person's address waiting, an address typed for them waits on its own
     * beside it, and answering one leaves the other (team.js): none of it tells whose an address is.
     *
     * The places waiting from before: picked when nothing waits under their account's address in
     * that project, as an offer by email always leaves something there; else typed. So each one
     * answers as it did, and only the offers made from now on are told apart. A new database has
     * no offers yet, nor the suite's email column, which its schema adds after these migrations.
     */
    up(d) {
      ensureColumn(d, 'projects_offers', 'by_id', 'by_id INTEGER NOT NULL DEFAULT 0');
      if (!d.columnsOf('users').includes('email')) return;
      d.run(`UPDATE projects_offers SET by_id = 1 WHERE by_id = 0 AND NOT EXISTS (
        SELECT 1 FROM projects_address_offers a JOIN users u ON u.id = projects_offers.user_id
        WHERE a.project_id = projects_offers.project_id AND a.email = u.email COLLATE NOCASE)`);
    },
  },
  {
    version: 18,
    name: 'import-refs',
    /**
     * What an import from another app brought in (import.js, Microsoft Project's XML first), by its
     * id there (`ref`: a task's UID) per file (`file_ref`: the file's GUID, or a hash the browser
     * makes): the same file brought again, or a newer one of the same project, adds only what is
     * new, into the project it made. One row per thing brought in: its task, or, under ref
     * ":project", the project a file went into. `import_id` is the run that made it, so the links
     * of a big project sent in pieces still count their ends as new. Each row goes with what it
     * points at, so a task purged from the trash comes in again with the next import; the
     * references are indexed for those deletions, which look the rows up by them.
     */
    up(d) {
      d.exec(`
CREATE TABLE IF NOT EXISTS projects_import_refs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source     TEXT NOT NULL,
  file_ref   TEXT NOT NULL,
  ref        TEXT NOT NULL,
  import_id  TEXT,
  project_id INTEGER REFERENCES projects_projects(id) ON DELETE CASCADE,
  task_id    INTEGER REFERENCES projects_tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (user_id, source, file_ref, ref)
);
CREATE INDEX IF NOT EXISTS idx_projects_import_refs_project ON projects_import_refs(project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_import_refs_task ON projects_import_refs(task_id) WHERE task_id IS NOT NULL;
`);
    },
  },
  {
    version: 19,
    name: 'offers-typed-unconfirmed',
    /**
     * A place offered by email goes only to an account that confirmed the address (team.js
     * offerByEmail); before, it also went to one that had only typed it into its profile. Those
     * places, typed (by_id 0) and not answered yet, go: an account that never confirmed its email,
     * whose address has an offer waiting in that project. The offer under the address stays, so
     * the account finds the place again once it confirms the address (store.js claimAddressOffers).
     * A place picked by name, one whose account confirmed its email, and one whose account has
     * another address now are left as they are. A new database has no offers yet, nor the suite's
     * columns of users, which its schema adds after these migrations.
     */
    up(d) {
      const columns = d.columnsOf('users');
      if (!columns.includes('email') || !columns.includes('email_verified_at')) return;
      d.run(`DELETE FROM projects_offers WHERE by_id = 0 AND EXISTS (
        SELECT 1 FROM users u JOIN projects_address_offers a ON a.email = u.email COLLATE NOCASE
        WHERE u.id = projects_offers.user_id AND u.email_verified_at IS NULL
          AND a.project_id = projects_offers.project_id)`);
    },
  },
];
