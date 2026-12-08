/**
 * What a host's /admin › Users asks of every account at once (createModule().usageAll and
 * storageAll, suite-core usage.js peaksOf): the same answer as usage(id) and storage(id) of each
 * one, in a fixed number of statements however many accounts there are.
 * Against a temporary database of this process, deleted at the end.
 * (scripts/measure-usage.js measures the same for hundreds of accounts, with times.)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-usage-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { run, tx, createUser } = await import('../server/db.js');
const { createModule } = await import('../server/module.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const { usage, storage, usageAll, storageAll } = createModule();

/* ------------------------------ the counter ------------------------------ */

const handle = suite.database.db;
const prepare = handle.prepare;
let seen = null;
handle.prepare = function counted(sql) {
  seen?.push(sql);
  return prepare.call(this, sql);
};

/** How many statements `fn` prepares, and what it returned. */
function counting(fn) {
  seen = [];
  try {
    const value = fn();
    return { value, statements: seen.length, sql: [...seen] };
  } finally {
    seen = null;
  }
}

/* ------------------------------ the install ------------------------------ */

const [ana, bea, carl, dani, eva, fran] = ['ana', 'bea', 'carl', 'dani', 'eva', 'fran']
  .map((name) => createUser({ username: `usage-${name}`, display_name: name }));

function project(owner, status, createdAt) {
  return Number(run(
    `INSERT INTO projects_projects (owner_id, name, status, created_at, updated_at, settings)
     VALUES (?, ?, ?, ?, '2030-01-01 00:00:00', '{}')`, owner.id, `${owner.username} ${status}`, status, createdAt,
  ).lastInsertRowid);
}

function task(projectId, { parent = null, by = null, changedBy = by, createdAt = '2026-01-01 08:00:00', updatedAt = createdAt } = {}) {
  return Number(run(
    `INSERT INTO projects_tasks (project_id, parent_id, title, created_by, updated_by, created_at, updated_at)
     VALUES (?, ?, 'Item', ?, ?, ?, ?)`, projectId, parent, by, changedBy, createdAt, updatedAt,
  ).lastInsertRowid);
}

let files = 0;
function file(taskId, who, size, createdAt) {
  files += 1;
  run(`INSERT INTO projects_task_files (task_id, user_id, path, name, mime, size, created_at)
       VALUES (?, ?, ?, 'a.pdf', 'application/pdf', ?, ?)`, taskId, who.id, `u/${files}.pdf`, size, createdAt);
}

tx(() => {
  // Ana: one project of each status; a phase broken down three levels deep, with tasks Carl and
  // Eva made and changed in it; files of hers and of others.
  const active = project(ana, 'active', '2026-02-01 09:00:00');
  const phase = task(active, { by: ana.id, createdAt: '2026-02-02 10:00:00' });
  const child = task(active, { parent: phase, by: ana.id, changedBy: carl.id, updatedAt: '2026-03-05 12:00:00' });
  const grandchild = task(active, { parent: child, by: eva.id, createdAt: '2026-03-07 07:30:00' });
  task(active, { parent: grandchild, by: ana.id, updatedAt: '2026-04-10 16:45:00' });
  file(child, ana, 1200, '2026-02-03 08:00:00');
  file(grandchild, carl, 3_000_000, '2026-05-01 11:11:11');
  const paused = project(ana, 'paused', '2026-01-15 09:00:00');
  task(paused, { by: ana.id });
  const done = project(ana, 'done', '2025-11-01 09:00:00');
  file(task(done, { by: ana.id }), ana, 500, '2025-11-02 09:00:00');
  const archived = project(ana, 'archived', '2025-10-01 09:00:00');
  task(archived, { parent: task(archived, { by: ana.id }), by: ana.id });

  // Bea: only finished, archived and paused projects; her latest is a project she made; a task
  // nobody remembers making (an account that went).
  task(project(bea, 'done', '2026-06-01 10:00:00'), { createdAt: '2026-06-02 10:00:00' });
  project(bea, 'archived', '2026-05-01 10:00:00');
  project(bea, 'paused', '2026-04-01 10:00:00');

  // Carl owns nothing: his tasks and files are in Ana's project (above) and in Fran's, in whose
  // teams he is (a file's room is its uploader's only while they are in its project: attachments.js).
  const shared = project(fran, 'active', '2026-07-01T10:00:00.000Z');
  for (const where of [active, shared]) run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'member')", where, carl.id);
  for (let n = 0; n < 5; n++) task(shared, { by: carl.id, createdAt: `2026-07-0${n + 2} 10:00:00` });
  file(task(shared, { by: fran.id }), carl, 42, '2026-07-20 18:00:00');
  file(task(shared, { by: fran.id }), fran, 7, '2026-07-21 18:00:00');

  // Dani has nothing at all. Eva only made one task in Ana's project.
});

const UNKNOWN = 987654;
const ids = [ana, bea, carl, dani, eva, fran].map((u) => u.id).concat(UNKNOWN);

/* -------------------------------- the tests ------------------------------ */

test('usageAll says of every account what usage says of each one', () => {
  const all = usageAll(ids);
  assert.ok(all instanceof Map);
  assert.deepEqual([...all.keys()], ids, 'every id asked, as it was given');
  for (const id of ids) assert.deepEqual(all.get(id), usage(id), `user ${id}`);

  // Not vacuous: the cases are there.
  const count = (id, item) => all.get(id).counts.find((c) => c.id === item).count;
  assert.equal(count(ana.id, 'projects'), 2, 'active and paused, not done or archived');
  assert.equal(count(ana.id, 'tasks'), 8, 'every level of every project of hers, whoever made it');
  assert.equal(count(ana.id, 'files'), 2);
  assert.equal(count(bea.id, 'projects'), 1);
  assert.equal(count(carl.id, 'tasks'), 0, 'what he does in others\' projects is theirs');
  assert.equal(count(carl.id, 'files'), 2);
  assert.equal(all.get(ana.id).active_at, '2026-04-10T16:45:00.000Z');
  assert.equal(all.get(bea.id).active_at, '2026-06-01T10:00:00.000Z');
  assert.equal(all.get(carl.id).active_at, '2026-07-20T18:00:00.000Z');
  assert.equal(all.get(eva.id).active_at, '2026-03-07T07:30:00.000Z');
  assert.equal(all.get(fran.id).active_at, '2026-07-21T18:00:00.000Z');
  for (const id of [dani.id, UNKNOWN]) {
    assert.deepEqual(all.get(id), {
      counts: [{ id: 'projects', count: 0, feature: 'projects.max' }, { id: 'tasks', count: 0 }, { id: 'files', count: 0 }],
      active_at: null,
    });
  }
});

test('storageAll says of every account what storage says of each one', () => {
  const all = storageAll(ids);
  assert.ok(all instanceof Map);
  assert.deepEqual([...all.keys()], ids);
  for (const id of ids) assert.equal(all.get(id), storage(id), `user ${id}`);
  assert.equal(all.get(carl.id), 3_000_042);
  assert.equal(all.get(dani.id), 0);
  assert.equal(all.get(UNKNOWN), 0);
});

test('Both read a fixed number of statements, however many accounts are asked', () => {
  const many = (n) => ids.concat(Array.from({ length: n - ids.length }, (_, i) => 100_000 + i));
  for (const [hook, perBatch] of [[usageAll, 4], [storageAll, 1]]) {
    const few = counting(() => hook(ids));
    assert.equal(few.statements, perBatch, `${hook.name}: ${ids.length} accounts`);
    const full = counting(() => hook(many(500)));
    assert.equal(full.value.size, 500);
    assert.equal(full.statements, perBatch, `${hook.name}: 500 accounts`);
    // Past 500, one more batch of the same queries.
    assert.equal(counting(() => hook(many(501))).statements, 2 * perBatch, `${hook.name}: 501 accounts`);
  }
  // One by one, as the host asked before: four statements each for usage, one for storage.
  assert.equal(counting(() => ids.forEach((id) => usage(id))).statements, 4 * ids.length);
  assert.equal(counting(() => ids.forEach((id) => storage(id))).statements, ids.length);
});

test('With { activity: false } (suite-core 0.275.0): the same counts, active_at null, its MAXes not run', () => {
  const all = usageAll(ids);
  const quiet = counting(() => usageAll(ids, { activity: false }));
  assert.equal(quiet.statements, 3);
  assert.ok(!quiet.sql.some((sql) => sql.includes('MAX(')), 'no MAX asked');
  for (const id of ids) {
    assert.deepEqual(quiet.value.get(id), { ...all.get(id), active_at: null }, `user ${id}`);
    assert.deepEqual(usage(id, { activity: false }), quiet.value.get(id));
  }
  assert.equal(all.get(ana.id).active_at, '2026-04-10T16:45:00.000Z', 'not vacuous: a date when asked');
  const one = counting(() => usage(ana.id, { activity: false }));
  assert.equal(one.statements, 3);
  assert.ok(!one.sql.some((sql) => sql.includes('MAX(')));
  // Asked for, or not said: as before.
  assert.deepEqual(usageAll(ids, { activity: true }), all);
  assert.deepEqual(usage(ana.id, { activity: true }), usage(ana.id));
  assert.equal(counting(() => usage(ana.id, {})).statements, 4);
});

test('An empty list asks nothing', () => {
  const none = counting(() => [usageAll([]), storageAll([])]);
  assert.equal(none.statements, 0);
  assert.deepEqual(none.value.map((m) => m.size), [0, 0]);
});
