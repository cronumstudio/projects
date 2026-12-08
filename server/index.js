/**
 * The server: the suite's (createApp, suite/app.js) with Projects' routes,
 * MCP tools and pages.
 *
 * The suite brings what every app of the suite does the same way: /health and
 * /version (the fingerprint of the frontend, so the installed PWA knows there
 * is something new), the security headers and the check against cross-site
 * requests, signing in and out in one or two steps, the admin's routes and
 * panel (/admin), the MCP transport on /mcp with its token or the built-in
 * OAuth, the discovery paths that must answer a clean 404, the static files
 * with the SPA fallback, hot reload by polling (HOT_RELOAD; the suite also
 * watches itself) and an orderly shutdown.
 *
 * What is Projects' own comes from module.js, the same a host takes when
 * Projects is one of its modules: its routes (api.js), its tools (mcp.js), how
 * the browser sees an account (serializeUser), and its own jobs —the daily
 * summary of dates (notices.js) and the sweep of files nobody owns
 * (attachments.js)—, which start() runs.
 */
import { createApp } from './suite/app.js';
import { suite } from './platform.js';
import { createModule } from './module.js';

const parts = createModule();
// Settings › About links the code that runs to its product's repository, named by the app's id
// (suite about.js). Projects' id stays `proyectos` (its cookie and database), while its repository
// is `projects`: on its own, About names that one. In a host this file doesn't run and the host's
// repository is named instead. SOURCE_URL, set by an install, still wins.
suite.config.install.about = { ...suite.config.install.about, of: { id: 'projects', version: parts.version } };
const app = createApp({ suite, ...parts });

// Projects' own timers. They never keep the process alive: on its own, they
// end with it, so what start() returns to stop them isn't needed here.
parts.start();

await app.listen();
