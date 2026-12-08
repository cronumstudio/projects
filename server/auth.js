/**
 * Who may do what: the session, the account and the MCP token are suite-core's
 * (createApp() in index.js reads them from the request, as platform.js set them
 * up from suite.config.js), and every route starts from `ctx.user`.
 */

/* ------------------------------ access ------------------------------------ */

/** The person asking, for a route only someone signed in may use: the suite's guard (401 `unauthorized`). */
export { requireUser } from './suite/http.js';
