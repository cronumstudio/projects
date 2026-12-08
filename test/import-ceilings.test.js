/**
 * A Microsoft Project file brought in pieces (POST /api/import, server/import.js) keeps to the
 * same task ceilings as a copy of an account: the pieces add up, and none can take a project
 * past MAX_TASKS_PER_PROJECT nor an account past MAX_TASKS_PER_ACCOUNT. The dry run says so too,
 * and a refused piece leaves nothing behind.
 *
 *   npm test (node --test test/import-ceilings.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-import-ceilings-'));
Object.assign(process.env, { DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { suite } = await import('../server/platform.js');
const { accounts } = suite;
const { get, run } = suite.database;
const store = await import('../server/store.js');
const { importProject } = await import('../server/import.js');
await import('../server/module.js');

const { MAX_TASKS_PER_PROJECT, MAX_TASKS_PER_ACCOUNT } = store;
const PIECE = 2000;

let counter = 0;
const person = (name) => {
  counter += 1;
  const user = accounts.create({ username: `${name}${counter}`, password: `${name}-secret-1`, email: `${name}${counter}@example.com` });
  return accounts.byId(user.id);
};

/** One piece of a file: tasks `from` to `from + count - 1`, by their UID there. */
const piece = (fileRef, from, count, extra = {}) => ({
  source: 'ms-project',
  import_id: `run-${fileRef}`,
  project: { ref: fileRef, name: `Plan ${fileRef}` },
  tasks: Array.from({ length: count }, (_, i) => ({ ref: String(from + i), title: `Task ${from + i}` })),
  dependencies: [],
  ...extra,
});

const refusal = (fn) => {
  try {
    fn();
    return null;
  } catch (err) {
    return err;
  }
};
const tasksIn = (projectId) => get('SELECT COUNT(*) AS n FROM projects_tasks WHERE project_id = ?', projectId).n;

test('the pieces of one file can fill a project up to its ceiling, and not one task past it', () => {
  const ana = person('ana');
  const file = 'office-move-0001';
  let projectId = null;
  for (let from = 1; from <= MAX_TASKS_PER_PROJECT; from += PIECE) {
    const count = Math.min(PIECE, MAX_TASKS_PER_PROJECT - from + 1);
    const res = importProject(ana, piece(file, from, count));
    projectId ??= res.project.id;
    assert.equal(res.project.id, projectId);
  }
  assert.equal(tasksIn(projectId), MAX_TASKS_PER_PROJECT);

  const one = piece(file, MAX_TASKS_PER_PROJECT + 1, 1);
  const dry = refusal(() => importProject(ana, { ...one, dry_run: true }));
  assert.equal(dry?.status, 400);
  assert.equal(dry.code, 'import_too_many_tasks');
  assert.deepEqual(dry.extra, { project: MAX_TASKS_PER_PROJECT, account: MAX_TASKS_PER_ACCOUNT });

  const err = refusal(() => importProject(ana, one));
  assert.equal(err?.code, 'import_too_many_tasks');
  assert.equal(tasksIn(projectId), MAX_TASKS_PER_PROJECT);

  // The same file again brings nothing new, so it isn't refused.
  const again = importProject(ana, piece(file, 1, PIECE));
  assert.equal(again.tasks.length, 0);
});

test('tasks in the trash count, and so do the account\'s other projects', () => {
  const bob = person('bob');
  const full = store.createProject(bob.id, { name: 'Full', color: '#0e7c86', icon: 'F' });
  // Every task the account may have but a few, in a project of its own, all in the trash.
  run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO projects_tasks (project_id, title, created_by, updated_by, deleted_at)
       SELECT ?, 'Filler', ?, ?, datetime('now') FROM n`, MAX_TASKS_PER_ACCOUNT - 10, full.id, bob.id, bob.id);
  assert.equal(store.tasksOwnedBy(bob.id), MAX_TASKS_PER_ACCOUNT - 10);

  const before = get('SELECT COUNT(*) AS n FROM projects_projects WHERE owner_id = ?', bob.id).n;
  const err = refusal(() => importProject(bob, piece('another-file-01', 1, 11)));
  assert.equal(err?.code, 'import_too_many_tasks');
  assert.equal(get('SELECT COUNT(*) AS n FROM projects_projects WHERE owner_id = ?', bob.id).n, before);

  const fits = importProject(bob, piece('another-file-01', 1, 10));
  assert.equal(fits.tasks.length, 10);
  assert.equal(store.tasksOwnedBy(bob.id), MAX_TASKS_PER_ACCOUNT);
});
