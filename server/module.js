/**
 * Projects as a module: what its server hands createApp(), for index.js to
 * start Projects on its own and for a host (suite-core host.js) to mount it at
 * its own path, beside other apps of the suite. Importing it creates Projects'
 * services (platform.js): on its own, its database; inside a host that is
 * loading it, the host's, with Projects' tables in it.
 *
 * `start()` runs Projects' own jobs, the same on its own and in a host: the
 * sweep of files nobody owns any more (at start and twice a day) and the check
 * of the daily summary of dates (every few minutes). It returns what stops
 * them.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { api, serializeUser, PROJECTS_PREFS } from './api.js';
import { INSTRUCTIONS, tools, describeError, brief } from './mcp.js';
import { APP_VERSION } from './version.js';
import { startNotices, flushNotices } from './notices.js';
import { sweepOrphanFiles, storageOf, storageAll, removeFilesOfProject } from './attachments.js';
import { all } from './db.js';
import { publish } from './events.js';
import { PROJECTS_DATA } from './portable.js';
import { sweep, handOverSharedProjects, usageOf, usageAll } from './store.js';
import { suite } from './platform.js';
import { metrics } from './metrics.js';
import { cards } from './cards.js';
import { calendar } from './calendar.js';
import { day } from './day.js';
import { sampleData } from './sample-data.js';
import { STANDING, STANDING_MORE, SITE } from '../public/js/standing.js';
import { inZoneOf } from './suite/time.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// An account that goes (deleted in the suite's /admin panel, or at its owner's request
// once its days are over) first hands its shared projects to their teams (store.js), then
// takes the files of the projects it keeps: the rows go by cascade, the files on disk would
// wait for the sweep of orphans, which deletes nothing when more than half the folder would
// go. (Before the rows go.) Once, on importing this file: on its own and in a host alike.
// Whoever was only offered a place in a project that goes with it is told (as when its owner
// deletes it, api.js), so the offer leaves their sidebar by itself: their offers are read again.
// Inside the same transaction as the deletion, which no request can come between.
suite.accounts.whenRemoved((userId) => {
  handOverSharedProjects(userId);
  for (const { id } of all('SELECT id FROM projects_projects WHERE owner_id = ?', userId)) removeFilesOfProject(id);
  const offered = all(`SELECT DISTINCT o.user_id FROM projects_offers o JOIN projects_projects p ON p.id = o.project_id
    WHERE p.owner_id = ? AND o.user_id <> ?`, userId, userId).map((r) => r.user_id);
  if (offered.length) publish({ type: 'project', userIds: offered, by: null });
});

/** How often the files nobody owns are swept, after the first time at start. */
const SWEEP_EVERY_MS = 12 * 3600 * 1000;

/**
 * What a failed job of Projects' is handed to: the host's `failed`
 * (suite-core 0.282.0: `failed(name)` → `(err) => void`, which logs it and tells the alerts, as the
 * host's own jobs), else only the log: on its own Projects gets none. → `(name) => (err) => void`.
 */
export function reporterOf(given = {}) {
  const hosted = typeof given?.failed === 'function' ? given.failed : null;
  return (name) => (err) => {
    if (hosted) {
      try {
        const told = hosted(name);
        if (typeof told === 'function') { told(err); return; }
      } catch (again) {
        console.error(`[projects] reporting ${name} failed:`, again);
      }
    }
    console.error(`[projects] ${name} failed:`, err);
  };
}

/**
 * A job that can't take the process down with it: what it throws, or the promise it returns
 * rejects with, goes to `failed(name)` (reporterOf), as Tasks' `safely`. Projects' sweep ran bare,
 * at start (inside the host's listen(): it could keep Work from starting) and in its setInterval
 * (an uncaught exception restarts the whole of Work).
 */
export function safely(name, fn, failed = reporterOf()) {
  const fail = (err) => {
    try { failed(name)(err); } catch (again) { console.error(`[projects] ${name} failed:`, err, again); }
  };
  return () => {
    try {
      const done = fn();
      if (typeof done?.catch === 'function') done.catch(fail);
    } catch (err) {
      fail(err);
    }
  };
}

/**
 * Projects' own timers: started on its own by index.js (no arguments), in a host by the host
 * (`{ day, uses }`, and from suite-core 0.282.0 its `failed` and `safely`, used when given).
 * → a function that stops them.
 */
function start(given = {}) {
  const failed = reporterOf(given);
  const guarded = (name, fn) => (typeof given?.safely === 'function' ? given.safely(name, fn) : safely(name, fn, failed));
  // Files nobody owns any more, with the suite's brakes. In a host the folder is
  // the module's own (DATA_DIR/uploads/proyectos): another module's files are never seen.
  const sweepFiles = guarded('file sweep', sweepOrphanFiles);
  sweepFiles();
  const sweeping = setInterval(sweepFiles, SWEEP_EVERY_MS);
  sweeping.unref();
  // The daily summary of what is due, checked every few minutes.
  const stopNotices = startNotices({ failed });
  // Stopped (a deploy restarts the process): the notices still grouping go now, not never. The
  // host waits for them a few seconds.
  return () => {
    clearInterval(sweeping);
    stopNotices();
    return flushNotices().catch((err) => console.error(`[notices] on stop: ${err.message}`));
  };
}

export function createModule() {
  return {
    publicDir: path.resolve(HERE, '..', 'public'),
    // A project's public page, which any site may put in an iframe (public-page.js): it only shows.
    embeds: ['/shared.html'],
    routes: api,
    // Today is the date where the person asking is (suite-core time.js): the suite runs each
    // request in their zone (`prefs.tz`, or the server's without one), as it does each tool, and
    // todayStr() and the date parser read it, through awaits too. What runs on its own (the daily
    // summary, the sweeps) has nobody's zone and uses the server's.
    zonedRoutes: true,
    // A host serves one MCP for all its modules: it takes this from here when it does.
    mcp: { instructions: INSTRUCTIONS, brief, describeError, tools },
    serializeUser,
    // Its preferences (api.js): the suite serves GET and PATCH /api/me with them, keeping the
    // other modules' keys of the same row in Cronum Work.
    prefs: PROJECTS_PREFS,
    version: APP_VERSION,
    // Copies of someone's data and of the whole install (Settings, /admin, scripts/data.js).
    portable: PROJECTS_DATA,
    // What a plan keeps for a while only (finished projects, with a week's notice): on the
    // suite's timers, createApp's on its own and the host's in Cronum Work.
    sweep,
    // What its tasks and projects look like to the other modules of Cronum Work (suite-core links.js).
    // A task's card shows the dates the chart draws, read in the zone of whoever asks, as the
    // calendar and the day below: one with only a duration and no predecessor floats on their today.
    // The links' routes and tools are the host's own, which run in the server's zone, so the
    // task's card puts itself in the asker's.
    cards: {
      ...cards,
      task: {
        ...cards.task,
        read: (user, id) => inZoneOf(user, () => cards.task.read(user, id)),
        readMany: (user, ids) => inZoneOf(user, () => cards.task.readMany(user, ids)),
        search: (user, text) => inZoneOf(user, () => cards.task.search(user, text)),
      },
    },
    // What it has on Cronum Work's calendar, by the days the chart draws (calendar.js). A task
    // with only a duration and no predecessor floats on today: today where the person asking is,
    // in whose zone the host asks it.
    calendar,
    // What someone has to do today and what they finished, for Cronum Work's daily summary
    // (day.js), asked in their zone like the calendar. Where the host sends that summary
    // (`suite.daySummary`), Projects' own of deadlines at eight doesn't go (notices.js).
    day,
    // Its part of Cronum Work's examples, made and taken away from Settings (sample-data.js): a
    // café's opening or an app's 1.0, as a plan around the person's today. A host without them ignores it.
    sampleData,
    // Its sections of Settings, for the other modules' Settings in a host to name (public/js/settings.js).
    settings: {
      sections: [
        { id: 'notices', icon: 'bell', label: 'settings.notices.title', hint: 'settings.notices.hint' },
        // Settings › Sharing (public/js/settings.js sharingSection, the kit's), as in every module.
        { id: 'shared', icon: 'users', label: 'kit.shared.title', hint: 'kit.shared.hint' },
      ],
      about: true,
      // Its instruction for an assistant, shown in Your AI in every module, and its website, linked
      // from its card in About (public/js/standing.js).
      standing: STANDING,
      standingMore: STANDING_MORE,
      site: SITE,
      // Its line in About's card: its catalog keeps it there, not under app.tagline.
      tagline: 'about.tagline',
    },
    // What it keeps of someone's files, for the host to add up against storage.mb.
    storage: storageOf,
    // What someone has here and how near their plan's cap, for the host's /admin › Users (store.js).
    usage: usageOf,
    // The same two of every account at once, for the host's list in /admin › Users (suite-core
    // usage.js peaksOf): a few queries for all of them, not a few per person.
    usageAll,
    storageAll,
    // What an administrator sees of its use in the host's Usage tab: what was made by day and a few
    // figures, counted only (metrics.js).
    metrics,
    // What its page asks first on a normal start, for a host to name with the page itself
    // (suite-core page-hints.js): who the person is and their projects, whether this install
    // sends notices, and «Next», the view a start opens with more than one project.
    preload: ['/api/bootstrap', '/api/push/config', '/api/next?days=7'],
    start,
  };
}
