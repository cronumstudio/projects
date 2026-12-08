/**
 * Projects as a product, for suite-core: what it is, the same for every
 * install. Where and how a copy runs —its address, its secrets— comes from the
 * environment instead (.env.example). Checked on start: a mistake here stops
 * the server, saying what is wrong. See the suite's docs/architecture.md,
 * section 5.
 *
 * It lives in server/ because that is the folder installs mount live.
 */
import { COMMON_FEATURES, pick } from './suite/plans.js';

export default {
  app: {
    id: 'proyectos',                   // also the cookie (proyectos_sid) and the database (proyectos.db)
    name: 'Projects',
    port: 3457,
    color: '#C2389E',                  // magenta: the accent of the OAuth consent screen and /admin
    icon: '/icons/favicon.svg?v=2',    // same version as the rest of the icons
    languages: ['en', 'es', 'fr', 'de', 'it'],   // the suite's texts; English is the fallback
  },

  // Projects are shared through their members: no groups. No billing. The
  // built-in OAuth for the MCP is on: Claude connects by pasting the /mcp URL
  // (MCP_OAUTH=off leaves only the manual tokens).
  // live: the suite serves the notice channel at /api/events (events.js publishes).
  // push: notifications to people's devices (/api/push/*; what they say and to
  // whom is notices.js). uploads: photos and PDFs on tasks, stored and served by
  // the suite; attachments.js keeps their table and who may see them.
  modules: { organizations: false, billing: false, live: true, push: true, uploads: true },

  accounts: { minPasswordLength: 10 },

  // What a plan may switch off or cap. Without PLANS there is one plan with
  // every default, free and unlimited; the hosted suite names its catalog
  // (PLANS=cronum-work, suite/plans.js). Each is decided by the project owner's
  // plan, except storage, which is whoever uploads. projects.max counts one's
  // own active and paused projects; retention.days sweeps finished and archived
  // ones, warning a week before (store.js, sweep); assign is giving a task to
  // someone else; mcp.calls_per_day is the suite transport's. publish is a
  // project's public page, which every plan has (public-page.js); embed,
  // putting that page in another website, is Pro's. sharing is offering a place
  // in a project's team (team.js), attachments is uploading files to its tasks
  // (attachments.js): every plan has them today, and the day one doesn't,
  // Projects stops as Tasks, Notes and Next do.
  features: {
    'projects.max': { type: 'limit', default: null, label: 'more open projects' },
    sharing: { type: 'flag', default: true, label: 'sharing projects with other people' },
    attachments: { type: 'flag', default: true, label: 'photos and files in tasks' },
    ...pick(COMMON_FEATURES, ['retention.days', 'storage.mb', 'assign', 'mcp.calls_per_day', 'publish', 'embed']),
    mcp: { type: 'flag', default: true, label: 'using Projects from an assistant' },
  },
};
