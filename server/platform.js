/**
 * Projects on the suite: its services, created once from suite.config.js and
 * the environment by suite-core (suite/app.js), for the rest of the server to
 * import — the database with Projects' migrations and then the suite's,
 * sessions, accounts, MCP tokens, the audit log, the brute-force brake and the
 * built-in OAuth for the MCP.
 *
 * A mistake in the configuration or the environment stops the start here,
 * saying what is wrong.
 */
import product from './suite.config.js';
import { createSuite } from './suite/app.js';
import { joinHost } from './suite/host.js';
import { MIGRATIONS } from './migrations.js';
import { textsFor } from './i18n.js';

const options = {
  config: product,
  migrations: MIGRATIONS,
  // The OAuth consent screen in the person's language —the user's saved one, else the
  // browser's, else the installation's default—, with Projects' sentence about the projects
  // (`oauth.wants`) over the suite's texts; the suite dresses it with app.color and app.icon.
  hooks: { texts: textsFor },
};

/**
 * As a module of a host (suite-core host.js, the app that brings several
 * together), the host's suite with Projects' own parts in it: its database,
 * session, accounts and push are the host's, and Projects' tables live in that
 * database under the scope `proyectos`. On its own, as always: joinHost() is
 * null and Projects makes its own.
 */
export const suite = joinHost(options) ?? createSuite(options);
