/**
 * A value no schedule means (a duration of 200 million days, 2026-13-01, a lag of a century), from a
 * copy imported by hand or a row from before the checks: the project it is in can't be derived, and
 * nobody else may pay for it — not the daily summary of the whole install, not the team's "Next",
 * search or cards. An import cleans such values on the way in, a migration cleans those already
 * stored, and a shift never writes a date outside the years the app draws.
 * Against a temporary database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-out-of-range-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { get, run, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const notices = await import('../server/notices.js');
const { resolveTaskRef } = await import('../server/resolve.js');
const { cards } = await import('../server/cards.js');
const { PROJECTS_DATA } = await import('../server/portable.js');
const { MIGRATIONS } = await import('../server/migrations.js');
const { todayStr } = await import('../server/dates.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const today = todayStr();
const ana = createUser({ username: 'range-ana', display_name: 'Ana' });
const ben = createUser({ username: 'range-ben', display_name: 'Ben' });

// Ben's healthy project, with a task due today; and a project of Ana's he is a member of, broken.
const healthy = store.createProject(ben.id, { name: 'Healthy', color: '#0e7c86', icon: 'P' });
const due = store.createTask(healthy.id, ben.id, { title: 'Due today', start_date: today, end_date: today });
const broken = store.createProject(ana.id, { name: 'Broken', color: '#0e7c86', icon: 'P' });
run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', broken.id, ben.id, 'member');
const huge = store.createTask(broken.id, ana.id, { title: 'Huge', start_date: today });
run('UPDATE projects_tasks SET duration_days = 200000000, end_date = NULL WHERE id = ?', huge.id);

test('the broken project really is broken', () => {
  assert.throws(() => store.getProjectTasks(broken.id), RangeError);
});

test("one broken project costs nobody else's summary", () => {
  assert.deepEqual(notices.dueByPerson(today).get(ben.id)?.map((i) => i.task.id), [due.id]);
});

test("nor its team's Next, search by title or cards", () => {
  const next = store.nextTasks(ben.id);
  assert.ok(next.flatMap((g) => g.tasks).some((t) => t.id === due.id), 'Next still lists the healthy project');
  assert.equal(resolveTaskRef(ben.id, 'Due today').id, due.id);
  assert.deepEqual(cards.task.search(ben, 'Due').map((c) => c.id), [due.id]);
  const card = cards.task.read(ben, huge.id);
  assert.equal(card.title, 'Huge', 'a task of the broken project still has a card');
});

test('an import cleans what no schedule means', () => {
  const clean = PROJECTS_DATA.tables.projects_tasks.clean;
  const row = clean({
    id: 1, title: 'x', start_date: '2026-13-01', end_date: '+010514-05', duration_days: 200000000, progress: 900,
  });
  assert.equal(row.start_date, null);
  assert.equal(row.end_date, null);
  assert.equal(row.duration_days, 3650);
  assert.equal(row.progress, 100);
  assert.deepEqual(clean({ id: 2, title: 'y', start_date: '2026-05-04', end_date: '2026-05-06', duration_days: null, progress: 40 }),
    { id: 2, title: 'y', start_date: '2026-05-04', end_date: '2026-05-06', duration_days: null, progress: 40 }, 'a good row as it was');
  const dep = PROJECTS_DATA.tables.dependencies.clean({ id: 1, type: 'XX', lag_days: 2e8 });
  assert.deepEqual([dep.type, dep.lag_days], ['FS', 365]);
});

test('a migration cleans what is already stored, and the project reads again', () => {
  const migration = MIGRATIONS.find((m) => m.name === 'out-of-range-values');
  assert.ok(migration, 'there is a migration for it');
  const other = store.createTask(broken.id, ana.id, { title: 'Bad date', start_date: today, end_date: today });
  run("UPDATE projects_tasks SET start_date = '2026-02-31', progress = -5 WHERE id = ?", other.id);
  migration.up(suite.database.db);
  assert.equal(get('SELECT duration_days FROM projects_tasks WHERE id = ?', huge.id).duration_days, 3650);
  assert.deepEqual({ ...get('SELECT start_date, progress FROM projects_tasks WHERE id = ?', other.id) },
    { start_date: null, progress: 0 });
  assert.doesNotThrow(() => store.getProjectTasks(broken.id));
});

test('a shift never takes a date outside the years the app draws', () => {
  const task = store.createTask(healthy.id, ben.id, { title: 'Pour concrete', start_date: today, end_date: today });
  assert.throws(() => store.shiftTask(task.id, ben.id, 100000), (err) => err.status === 400);
  assert.throws(() => store.shiftTask(task.id, ben.id, 3000000), (err) => err.status === 400);
  assert.deepEqual({ ...get('SELECT start_date, end_date FROM projects_tasks WHERE id = ?', task.id) },
    { start_date: today, end_date: today }, 'nothing moved');
  assert.equal(store.shiftTask(task.id, ben.id, 3), 1);
});
