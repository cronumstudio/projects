/**
 * Settings › Projects › Your data › Import: what a copy holds, said before anything changes
 * (public/js/settings.js dataSummary). The server counts a copy by today's table names
 * (suite-core portability.js reads an older copy's under the names they had, `was`), and the
 * summary still read the old ones: a copy with 8 tasks said "no tasks". The counts here have the shape POST /api/me/import answers in copy.tables.
 * Its parts are joined as in every module (the kit's summaryOf): as the language joins
 * quantities, so in Spanish two of them take a «y».
 * The browser's code run in Node over the kit's fake DOM, with the catalogs the server hands out.
 *
 *   node --test test/data-summary.test.js
 */
import test, { after } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The server's declaration of its data opens the database when it loads: in a folder of its own,
// never the repository's data/ (CLAUDE.md: no test writes into the repository), where a run of
// another branch left a database this one couldn't open.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-summary-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';
const { PROJECTS_DATA } = await import('../server/portable.js');
const { suite } = await import('../server/platform.js');
after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});
installFakeDom();
globalThis.window = globalThis;
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
globalThis.fetch = async (url) => {
  const lang = /\/i18n\/(\w+)\.json/.exec(String(url))?.[1];
  return catalogs[lang]
    ? new Response(JSON.stringify(catalogs[lang]), { headers: { 'content-type': 'application/json' } })
    : new Response('{}', { status: 404 });
};

const { dataSummary } = await import('../public/js/settings.js');
const { loadLanguage } = await import('../server/suite/web/i18n.js');
/** Every table the app declares, with as many rows as given: what a full copy counts. */
const every = (n) => Object.fromEntries(Object.keys(PROJECTS_DATA.tables).map((name) => [name, n]));

test('a copy counted by today’s names says its projects and tasks', async () => {
  await loadLanguage('es', { remember: false });
  const said = dataSummary({ projects_projects: 2, project_members: 1, projects_tasks: 8, dependencies: 3 });
  assert.match(said, /^2 proyectos, 8 tareas, 3 /);
  // Every part a full copy has, read from a table the app still declares: no "none" left.
  const full = dataSummary(every(7));
  assert.equal(full.split(', ').length, 4, full);
  assert.ok(full.split(', ').every((part) => part.startsWith('7 ')), full);
});

test('counts by the names the tables had still read', async () => {
  await loadLanguage('es', { remember: false });
  assert.match(dataSummary({ projects: 2, tasks: 8 }), /^2 proyectos y 8 tareas$/);
  assert.doesNotMatch(dataSummary({}), /\d/);
});
