/**
 * What a host's admin "Usage" tab asks of Projects (createModule().metrics): tasks created by
 * person and day, five figures, the excluded accounts left out, the words in five languages, and
 * a fixed number of statements. Against a temporary database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-metrics-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { run, tx, createUser } = await import('../server/db.js');
const { createModule } = await import('../server/module.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const { metrics } = createModule();
const SINCE = '2026-11-02T00:00:00.000Z';

const [ana, bea, test1] = ['ana', 'bea', 'tester']
  .map((name) => createUser({ username: `metrics-${name}`, display_name: name }));

function project(owner, status, createdAt, finishedAt = null) {
  return Number(run(
    `INSERT INTO projects_projects (owner_id, name, status, created_at, finished_at, settings)
     VALUES (?, 'P', ?, ?, ?, '{}')`, owner.id, status, createdAt, finishedAt,
  ).lastInsertRowid);
}

function task(projectId, by, createdAt, deletedAt = null) {
  return Number(run(
    `INSERT INTO projects_tasks (project_id, title, created_by, created_at, deleted_at) VALUES (?, 'T', ?, ?, ?)`,
    projectId, by?.id ?? null, createdAt, deletedAt,
  ).lastInsertRowid);
}

tx(() => {
  const a1 = project(ana, 'active', '2026-11-03 09:00:00');
  const a2 = project(ana, 'done', '2026-09-01 09:00:00', '2026-11-10T12:00:00.000Z');
  project(ana, 'archived', '2026-08-01 09:00:00', '2026-10-01T12:00:00.000Z');
  const b1 = project(bea, 'active', '2026-11-05T08:00:00.000Z');
  const t1 = project(test1, 'active', '2026-11-04 09:00:00');

  // Tasks: two by Ana on one day (one in the trash), one by Bea whose account's tasks are in Ana's
  // project, one nobody remembers making (it is its project's owner's), one before the period.
  task(a1, ana, '2026-11-03 10:00:00');
  task(a1, ana, '2026-11-03 11:00:00', '2026-11-04 08:00:00');
  const later = task(a1, bea, '2026-11-05T09:30:00.000Z');
  task(a1, null, '2026-11-06 07:00:00');
  task(a1, ana, '2026-10-30 23:59:59');
  const first = task(b1, bea, '2026-11-05 10:00:00');
  task(t1, test1, '2026-11-04 12:00:00');

  // Bea is in Ana's team; the tester is in Bea's, so one shared project is left once the tester is out.
  run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'member')", a1, bea.id);
  run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'member')", b1, test1.id);
  run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'owner')", a1, ana.id);
  run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'owner')", b1, bea.id);

  run(`INSERT INTO dependencies (project_id, predecessor_id, successor_id, created_at) VALUES (?, ?, ?, '2026-11-06 10:00:00')`,
    a1, later, first);
  run(`INSERT INTO dependencies (project_id, predecessor_id, successor_id, created_at) VALUES (?, ?, ?, '2026-10-06 10:00:00')`,
    a2, later, a2);
});

const figures = (answer) => Object.fromEntries(answer.figures.map((f) => [f.label.en, f.value]));

test('tasks created come by person and UTC day, the trashed ones too', () => {
  const { made } = metrics({ since: SINCE, excluded: [test1.id] });
  assert.deepEqual(made.rows, [
    { user_id: ana.id, day: '2026-11-03', count: 2 },
    { user_id: bea.id, day: '2026-11-05', count: 2 },
    // Nobody remembers making it: its project's owner did.
    { user_id: ana.id, day: '2026-11-06', count: 1 },
  ]);
});

test('excluded accounts are left out of the rows and of every figure', () => {
  const all = metrics({ since: SINCE, excluded: [] });
  assert.ok(all.made.rows.some((row) => row.user_id === test1.id));
  assert.deepEqual(figures(all), {
    'Projects created': 3, 'Projects finished': 1, 'People with a project': 3,
    'Shared projects': 2, 'Dependencies between tasks': 1,
  });
  const some = metrics({ since: SINCE, excluded: [test1.id] });
  assert.ok(some.made.rows.every((row) => row.user_id !== test1.id));
  assert.deepEqual(figures(some), {
    'Projects created': 2, 'Projects finished': 1, 'People with a project': 2,
    'Shared projects': 1, 'Dependencies between tasks': 1,
  });
  assert.equal(metrics({ since: SINCE, excluded: [ana.id, bea.id, test1.id] }).made.rows.length, 0);
});

test('a project in the trash is nobody\'s now', () => {
  const lone = createUser({ username: 'metrics-lone', display_name: 'lone' });
  const id = project(lone, 'active', '2026-11-08 09:00:00');
  assert.equal(figures(metrics({ since: SINCE }))['People with a project'], 4);
  run("UPDATE projects_projects SET deleted_at = '2026-11-09 09:00:00' WHERE id = ?", id);
  assert.equal(figures(metrics({ since: SINCE }))['People with a project'], 3);
});

test('every label, hint and name is written in the five languages', () => {
  const answer = metrics({ since: SINCE });
  const words = [answer.made.label, ...answer.figures.flatMap((f) => [f.label, f.hint])];
  for (const word of words) {
    for (const lang of ['en', 'es', 'fr', 'de', 'it']) {
      assert.equal(typeof word[lang], 'string', `${word.en} in ${lang}`);
      assert.ok(word[lang].length > 0);
    }
  }
  assert.equal(answer.made.label.es, 'Tareas creadas');
  assert.ok(answer.figures.length >= 2 && answer.figures.length <= 6);
});

test('it takes a fixed number of statements however many accounts there are', () => {
  const handle = suite.database.db;
  const prepare = handle.prepare;
  let seen = 0;
  handle.prepare = function counted(sql) { seen += 1; return prepare.call(this, sql); };
  try {
    metrics({ since: SINCE, excluded: [test1.id] });
    const few = seen;
    for (let n = 0; n < 5; n++) {
      const person = createUser({ username: `metrics-more-${n}`, display_name: 'more' });
      task(project(person, 'active', '2026-11-09 09:00:00'), person, '2026-11-09 10:00:00');
    }
    seen = 0;
    metrics({ since: SINCE, excluded: [test1.id] });
    assert.equal(seen, few);
    assert.ok(seen <= 6);
  } finally {
    handle.prepare = prepare;
  }
});
