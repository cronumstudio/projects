/**
 * A whole project in the trash (store.js, a project in the trash): deleting one sets it aside
 * with its tasks, one date for all; every read leaves it out; restoring it brings back exactly
 * that with its team, and only its owner brings it back or destroys it, by hand or when their
 * plan's retention.days pass. Against a temporary database of this process, with the suite's
 * plans (PLANS=cronum-work: Free keeps 90 days), deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-project-trash-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';
process.env.PLANS = 'cronum-work';

const { suite } = await import('../server/platform.js');
const { run, get, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const { cards } = await import('../server/cards.js');
const pub = await import('../server/public-page.js');
const { PROJECTS_DATA } = await import('../server/portable.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const ana = createUser({ username: 'ana', display_name: 'Ana' });
const bea = createUser({ username: 'bea', display_name: 'Bea' });

const refused = (fn, status, code) => assert.throws(fn, (err) => err.status === status && err.code === code);
const project = (owner, name, fields = {}) => store.createProject(owner.id, { name, color: '#0e7c86', icon: '🌱', ...fields });
const task = (p, owner, title) => store.createTask(p.id, owner.id, { title });
const row = (id) => get('SELECT * FROM projects_projects WHERE id = ?', id);
const taskRow = (id) => get('SELECT * FROM projects_tasks WHERE id = ?', id);
const member = (p, user) => run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'member')", p.id, user.id);

/** A file of a task, on disk under DATA_DIR/uploads like the suite keeps them. → its row. */
function fileOn(taskId, userId, name) {
  const rel = `${userId}/${name}`;
  mkdirSync(path.join(DATA_DIR, 'uploads', String(userId)), { recursive: true });
  writeFileSync(path.join(DATA_DIR, 'uploads', rel), 'x');
  run(`INSERT INTO projects_task_files (task_id, user_id, path, name, mime, size)
       VALUES (?, ?, ?, ?, 'application/pdf', 1)`, taskId, userId, rel, name);
  return get('SELECT * FROM projects_task_files WHERE path = ?', rel);
}
const onDisk = (file) => existsSync(path.join(DATA_DIR, 'uploads', file.path));

test('a project goes to the trash with its tasks, one date for all, and nothing reaches it', () => {
  const p = project(ana, 'Casa');
  const live = task(p, ana, 'Pintar');
  const apart = task(p, ana, 'Tirada antes');
  store.deleteTask(apart.id, ana.id);
  run("UPDATE projects_tasks SET deleted_at = datetime('now', '-1 hour') WHERE id = ?", apart.id);
  member(p, bea);
  run("UPDATE projects_projects SET public_token = 'a'||'bcdefghijklmnopqrstuvwxyz0123456789ABCDEF' WHERE id = ?", p.id);
  const token = row(p.id).public_token;
  pub.publicView(token);

  const audience = store.trashProject(row(p.id), ana.id);
  assert.ok(audience.includes(bea.id), 'who to tell');
  const thrown = row(p.id);
  assert.ok(thrown.deleted_at, 'it stays, marked');
  assert.equal(thrown.deleted_by, ana.id);
  assert.equal(taskRow(live.id).deleted_at, thrown.deleted_at, 'its tasks, the same date');
  assert.equal(taskRow(live.id).trash_root, null, 'and no entries of its own trash');
  assert.notEqual(taskRow(apart.id).deleted_at, thrown.deleted_at, 'what was thrown before keeps its own');

  assert.equal(store.visibleProjectIds(ana.id).includes(p.id), false);
  assert.equal(store.visibleProjectIds(bea.id).includes(p.id), false);
  refused(() => store.projectAccess(p.id, ana.id), 404, 'project_not_found');
  refused(() => store.projectAccess(p.id, bea.id), 404, 'project_not_found');
  refused(() => pub.publicView(token), 404, 'public_not_found');
  assert.equal(cards.project.read(ana, p.id), 'gone');
  assert.equal(cards.task.read(ana, live.id), 'gone');

  const { projects } = store.trashedProjects(ana);
  const entry = projects.find((x) => x.id === p.id);
  assert.equal(entry.task_count, 1, 'what it took, not what was thrown before');
  assert.equal(store.trashedProjects(bea).projects.length, 0, 'only its owner sees it there');
});

test('restoring brings back exactly what went with it, its team, its files and its public page', () => {
  const p = project(ana, 'Obra');
  const live = task(p, ana, 'Cimientos');
  const file = fileOn(live.id, ana.id, 'plano.pdf');
  const apart = task(p, ana, 'Apartada');
  store.deleteTask(apart.id, ana.id);
  run("UPDATE projects_tasks SET deleted_at = datetime('now', '-1 hour') WHERE id = ?", apart.id);
  member(p, bea);
  run("UPDATE projects_projects SET public_token = 'z'||'bcdefghijklmnopqrstuvwxyz0123456789ABCDEF' WHERE id = ?", p.id);
  const token = row(p.id).public_token;

  store.trashProject(row(p.id), ana.id);
  assert.equal(onDisk(file), true, 'its files stay on the disk');
  refused(() => store.restoreProject(p.id, bea.id), 404, 'not_in_trash');
  refused(() => store.purgeProject(p.id, bea.id), 404, 'not_in_trash');

  const back = store.restoreProject(p.id, ana.id);
  assert.equal(back.deleted_at, null);
  assert.equal(taskRow(live.id).deleted_at, null);
  assert.equal(taskRow(live.id).deleted_by, null);
  assert.ok(taskRow(apart.id).deleted_at, 'what was thrown before stays in its trash');
  assert.equal(store.trashOf(row(p.id), ana.id).tasks.some((t) => t.id === apart.id), true);
  assert.equal(store.visibleProjectIds(bea.id).includes(p.id), true, 'and its team has it again');
  assert.equal(onDisk(file), true);
  pub.publicView(token);
  refused(() => store.restoreProject(p.id, ana.id), 404, 'not_in_trash');
});

test('an offer of a project in the trash is not shown or taken, and comes back with it', () => {
  const p = project(ana, 'Ofrecido');
  run("INSERT INTO projects_offers (project_id, user_id, role, invited_by, created_at) VALUES (?, ?, 'member', ?, datetime('now'))", p.id, bea.id, ana.id);
  store.trashProject(row(p.id), ana.id);
  assert.equal(store.offersFor(bea.id).some((o) => o.id === p.id), false);
  refused(() => store.acceptOffer(p.id, bea.id), 404, 'no_pending_invitation');
  store.restoreProject(p.id, ana.id);
  assert.equal(store.offersFor(bea.id).some((o) => o.id === p.id), true);
});

test('coming back asks for a place in the plan, and in the trash a project leaves its own', () => {
  const eva = createUser({ username: 'eva', display_name: 'Eva' });
  const limit = suite.entitlements.limit(eva, 'projects.max');
  assert.ok(limit >= 1, 'Free has a cap on projects');
  const made = Array.from({ length: limit - store.activeProjectsOf(eva.id) }, (_, at) => project(eva, `P${at}`));
  assert.equal(store.activeProjectsOf(eva.id), limit);
  store.trashProject(row(made[0].id), eva.id);
  assert.equal(store.activeProjectsOf(eva.id), limit - 1, 'the trash does not count');
  project(eva, 'Otro');
  refused(() => store.restoreProject(made[0].id, eva.id), 402, 'plan_limit');
  assert.ok(row(made[0].id).deleted_at, 'and it stays in the trash');
  // A finished one doesn't count against the cap, so it needs no place.
  run("UPDATE projects_projects SET status = 'done' WHERE id = ?", made[0].id);
  assert.equal(store.restoreProject(made[0].id, eva.id).deleted_at, null);
});

test('purging takes it for good with its files, and emptying takes what is in the trash', () => {
  const p = project(ana, 'Fuera');
  const live = task(p, ana, 'Adiós');
  const file = fileOn(live.id, ana.id, 'adios.pdf');
  refused(() => store.purgeProject(p.id, ana.id), 404, 'not_in_trash');
  store.trashProject(row(p.id), ana.id);
  assert.equal(store.purgeProject(p.id, ana.id).files, 1);
  assert.equal(row(p.id), undefined);
  assert.equal(taskRow(live.id), undefined);
  assert.equal(onDisk(file), false);

  const ona = createUser({ username: 'ona', display_name: 'Ona' });
  const one = project(ona, 'Uno');
  const two = project(ona, 'Dos');
  const alive = project(ona, 'Vivo');
  store.trashProject(row(one.id), ona.id);
  store.trashProject(row(two.id), ona.id);
  assert.deepEqual(store.emptyProjectsTrash(ona.id), { purged: 2, files: 0 });
  assert.equal(row(one.id), undefined);
  assert.equal(row(two.id), undefined);
  assert.ok(row(alive.id), 'what is alive stays');
});

test('on Free one goes by itself after 90 days, with its files; before, nothing goes', () => {
  const vera = createUser({ username: 'vera', display_name: 'Vera' });
  const old = project(vera, 'Viejo');
  const oldTask = task(old, vera, 'Vieja');
  const oldFile = fileOn(oldTask.id, vera.id, 'vieja.pdf');
  const recent = project(vera, 'Reciente');
  const recentTask = task(recent, vera, 'Reciente');
  store.trashProject(row(old.id), vera.id);
  store.trashProject(row(recent.id), vera.id);
  const age = (p, days) => {
    const at = get('SELECT datetime(\'now\', ?) AS at', `-${days} days`).at;
    const was = row(p.id).deleted_at;
    run('UPDATE projects_tasks SET deleted_at = ? WHERE project_id = ? AND deleted_at = ?', at, p.id, was);
    run('UPDATE projects_projects SET deleted_at = ? WHERE id = ?', at, p.id);
  };
  age(old, 91);
  age(recent, 80);

  const removed = store.sweep();
  assert.ok(removed.trashed_projects >= 1);
  assert.equal(row(old.id), undefined);
  assert.equal(taskRow(oldTask.id), undefined);
  assert.equal(onDisk(oldFile), false);
  assert.ok(row(recent.id).deleted_at);
  assert.ok(taskRow(recentTask.id).deleted_at);
});

test('a finished project in the trash waits for the trash, not for the sweep of finished ones', () => {
  const nia = createUser({ username: 'nia', display_name: 'Nia' });
  const done = project(nia, 'Acabado');
  run("UPDATE projects_projects SET status = 'done', finished_at = datetime('now', '-200 days') WHERE id = ?", done.id);
  store.trashProject(row(done.id), nia.id);
  store.sweep();
  const after = row(done.id);
  assert.ok(after, 'it is still there');
  assert.equal(after.warned_at, null, 'and nobody is warned about it');
});

test('coming back, a notice given before it was thrown away no longer holds', () => {
  const uma = createUser({ username: 'uma', display_name: 'Uma' });
  const done = project(uma, 'Avisado');
  run("UPDATE projects_projects SET status = 'done', finished_at = datetime('now', '-200 days'), warned_at = datetime('now', '-30 days') WHERE id = ?", done.id);
  store.trashProject(row(done.id), uma.id);
  store.sweep();
  assert.ok(row(done.id), 'in the trash the sweep of finished ones leaves it');
  assert.equal(store.restoreProject(done.id, uma.id).warned_at, null);
  store.sweep();
  assert.ok(row(done.id), 'and it is warned about first, not swept at once');
  assert.ok(row(done.id).warned_at, 'with a notice of its own');
});

test('whoever leaves does not pass on what they had thrown away', () => {
  const zoe = createUser({ username: 'zoe', display_name: 'Zoe' });
  const kept = project(zoe, 'Vivo');
  const thrown = project(zoe, 'Tirado');
  member(kept, bea);
  member(thrown, bea);
  store.trashProject(row(thrown.id), zoe.id);
  assert.deepEqual(store.passingOn(zoe.id), ['Vivo']);
  assert.deepEqual(store.handOverSharedProjects(zoe.id), [kept.id]);
  assert.equal(row(thrown.id).owner_id, zoe.id);
});

test('a copy carries who threw a project away', () => {
  assert.equal(PROJECTS_DATA.tables.projects_projects.refs.deleted_by, 'users');
});
