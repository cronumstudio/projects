/**
 * The sidebar's projects put in order by dragging them: each person's own order, kept by POST /api/projects/order (store.js orderProjects),
 * and the one the list of projects answers in. A shared project keeps each person's place; a new
 * one goes after the ones put in order. The order travels in a copy (portable.js).
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-sidebar-order-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { run, all, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const { PROJECTS_DATA } = await import('../server/portable.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const ana = createUser({ username: 'ana', display_name: 'Ana' });
const bea = createUser({ username: 'bea', display_name: 'Bea' });
const project = (owner, name) => store.createProject(owner.id, { name, color: '#0e7c86', icon: '🌱' });
const member = (p, user) => run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'member')", p.id, user.id);
const names = (user) => store.listProjects(user.id).map((p) => p.name);

const one = project(ana, 'One');
const two = project(ana, 'Two');
const three = project(ana, 'Three');
const hers = project(bea, 'Hers');
member(one, bea);

test('without an order of their own, the sidebar keeps the order it had: by when each was made', () => {
  assert.deepEqual(names(ana), ['One', 'Two', 'Three']);
});

test('dropped in a new order, that is the order the projects come in, for that person alone', () => {
  assert.deepEqual(store.orderProjects(ana.id, [three.id, one.id, two.id]), [three.id, one.id, two.id]);
  assert.deepEqual(names(ana), ['Three', 'One', 'Two']);
  // Bea sees «One» (shared with her) where she had it: Ana's order is Ana's.
  assert.deepEqual(names(bea), ['One', 'Hers']);
  store.orderProjects(bea.id, [hers.id, one.id]);
  assert.deepEqual(names(bea), ['Hers', 'One']);
  assert.deepEqual(names(ana), ['Three', 'One', 'Two']);
});

test('a project someone can’t see is left out of their order, and a repeated or odd id costs nothing', () => {
  assert.deepEqual(store.orderProjects(bea.id, [one.id, two.id, one.id, 'x', -4, hers.id]), [one.id, hers.id]);
  assert.deepEqual(all('SELECT project_id FROM projects_sidebar_order WHERE user_id = ? ORDER BY position', bea.id)
    .map((r) => r.project_id), [one.id, hers.id]);
  assert.throws(() => store.orderProjects(bea.id, 'nope'), (err) => err.status === 400 && err.code === 'field_required');
});

test('a new project goes after the ones put in order; one deleted for good takes its place with it', () => {
  store.orderProjects(ana.id, [three.id, one.id, two.id]);
  project(ana, 'Four');
  assert.deepEqual(names(ana), ['Three', 'One', 'Two', 'Four']);
  run('DELETE FROM projects_projects WHERE id = ?', two.id);
  assert.equal(all('SELECT 1 FROM projects_sidebar_order WHERE project_id = ?', two.id).length, 0);
  assert.deepEqual(names(ana), ['Three', 'One', 'Four']);
});

test('the order is in the copies of an account and of the install, with its references', () => {
  assert.deepEqual(PROJECTS_DATA.tables.projects_sidebar_order, { refs: { user_id: 'users', project_id: 'projects_projects' } });
});

test('the route takes the order, and the sidebar sends it once a project is dropped', () => {
  const api = readFileSync(path.join(ROOT, 'server', 'api.js'), 'utf8');
  assert.match(api, /api\.post\('\/api\/projects\/order', async \(ctx\) => \{\n\s*const user = requireUser\(ctx\);\n\s*const body = await readJson\(ctx\.req\);\n\s*sendJson\(ctx\.res, 200, \{ ids: orderProjects\(user\.id, body\.ids\) \}\);/);
  assert.ok(api.indexOf("api.post('/api/projects/order'") < api.indexOf("api.get('/api/projects/:id'"), 'before the routes of one project');
  const store = readFileSync(path.join(ROOT, 'public', 'js', 'store.js'), 'utf8');
  assert.match(store, /write\(\{ method: 'POST', path: '\/api\/projects\/order', body: \{ ids \} \}\)/);
});
