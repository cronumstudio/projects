/**
 * Projects as a module of a host (suite-core host.js), the way the app that
 * brings the suite's apps together runs it: Projects at /projects/, and the
 * host's database, sign-in, push and /admin at the root. For the smoke test,
 * and to try it by hand:
 *
 *   PORT=3471 DATA_DIR=./data-host ADMIN_PASSWORD=… node scripts/as-module.js
 *
 * The host here is a bare one, only for this: it has no pages of its own, so /
 * opens Projects. Its database is DATA_DIR/host.db, with Projects' tables in it
 * under the scope `proyectos` (its app.id), and its photos and PDFs go to
 * DATA_DIR/uploads/proyectos.
 *
 * Never point DATA_DIR at data/ (CLAUDE.md): that folder is the live install's.
 */
import { createHost } from '../server/suite/host.js';

const host = await createHost({
  config: {
    app: { id: 'host', name: 'Host', port: 3471, languages: ['en', 'es', 'fr', 'de', 'it'] },
    // What Projects uses that is one for the whole host: notices on people's
    // devices (push). Its live channel and its uploads are its own.
    modules: { live: true, push: true },
  },
  modules: [{ mount: 'projects', entry: new URL('../server/module.js', import.meta.url) }],
});
await host.listen();
