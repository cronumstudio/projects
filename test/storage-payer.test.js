/**
 * Whose storage a file takes up (attachments.js PAYER):
 * its uploader's while it is in use and they are in its project; its project owner's once it is in
 * the trash (on its own, with its task or with the whole project) or its uploader has left. The
 * owner is who can empty that trash: a member used to keep paying for what they had thrown away in
 * someone else's project, with no way to free it. storage, usage's files and the /admin list of
 * every account (storageAll) say the same.
 * Against a temporary database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-payer-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { run, createUser } = await import('../server/db.js');
const { createModule } = await import('../server/module.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const { usage, storage, storageAll } = createModule();

const [ana, bea, carl] = ['ana', 'bea', 'carl'].map((name) => createUser({ username: `payer-${name}`, display_name: name }));

const project = (owner) => Number(run(
  `INSERT INTO projects_projects (owner_id, name, status, settings) VALUES (?, ?, 'active', '{}')`, owner.id, `${owner.username}'s`,
).lastInsertRowid);
const task = (projectId, by) => Number(run(
  `INSERT INTO projects_tasks (project_id, title, created_by, updated_by) VALUES (?, 'Item', ?, ?)`, projectId, by.id, by.id,
).lastInsertRowid);
let made = 0;
const file = (taskId, who, size) => {
  made += 1;
  return Number(run(`INSERT INTO projects_task_files (task_id, user_id, path, name, mime, size)
       VALUES (?, ?, ?, 'a.pdf', 'application/pdf', ?)`, taskId, who.id, `u/${made}.pdf`, size).lastInsertRowid);
};
const join = (projectId, who) => run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'member')", projectId, who.id);
const files = (who) => usage(who.id).counts.find((c) => c.id === 'files').count;

// Ana's project, with Bea and Carl in its team; each uploads to a task of their own.
const shop = project(ana);
join(shop, bea);
join(shop, carl);
const beaTask = task(shop, bea);
const carlTask = task(shop, carl);
const anaFile = file(task(shop, ana), ana, 1000);
const beaFile = file(beaTask, bea, 200);
file(carlTask, carl, 30);
// Bea's own project, with one file of hers.
file(task(project(bea), bea), bea, 4);

/** storage and the files of usage, of each one; and the /admin list says the same. */
function room() {
  const all = storageAll([ana.id, bea.id, carl.id]);
  for (const who of [ana, bea, carl]) assert.equal(all.get(who.id), storage(who.id), `storageAll of ${who.username}`);
  return { ana: storage(ana.id), bea: storage(bea.id), carl: storage(carl.id), files: [ana, bea, carl].map(files) };
}

test('In use, a file is its uploader\'s, whoever owns the project', () => {
  assert.deepEqual(room(), { ana: 1000, bea: 204, carl: 30, files: [1, 2, 1] });
});

test('Thrown away on its own, it is the owner\'s, who can empty the trash; brought back, its uploader\'s again', () => {
  run("UPDATE projects_task_files SET deleted_at = datetime('now') WHERE id = ?", beaFile);
  assert.deepEqual(room(), { ana: 1200, bea: 4, carl: 30, files: [2, 1, 1] });
  run('UPDATE projects_task_files SET deleted_at = NULL WHERE id = ?', beaFile);
  assert.deepEqual(room(), { ana: 1000, bea: 204, carl: 30, files: [1, 2, 1] });
});

test('Thrown away with its task, the same', () => {
  run("UPDATE projects_tasks SET deleted_at = datetime('now') WHERE id = ?", carlTask);
  assert.deepEqual(room(), { ana: 1030, bea: 204, carl: 0, files: [2, 2, 0] });
  run('UPDATE projects_tasks SET deleted_at = NULL WHERE id = ?', carlTask);
});

test('Its uploader out of the team: the owner\'s', () => {
  run('DELETE FROM project_members WHERE project_id = ? AND user_id = ?', shop, carl.id);
  assert.deepEqual(room(), { ana: 1030, bea: 204, carl: 0, files: [2, 2, 0] });
  join(shop, carl);
});

test('The whole project in the trash: everything in it is the owner\'s', () => {
  run("UPDATE projects_projects SET deleted_at = datetime('now') WHERE id = ?", shop);
  assert.deepEqual(room(), { ana: 1230, bea: 4, carl: 0, files: [3, 1, 0] });
  run('UPDATE projects_projects SET deleted_at = NULL WHERE id = ?', shop);
  // The owner's own file thrown away stays theirs.
  run("UPDATE projects_task_files SET deleted_at = datetime('now') WHERE id = ?", anaFile);
  assert.deepEqual(room(), { ana: 1000, bea: 204, carl: 30, files: [1, 2, 1] });
});
