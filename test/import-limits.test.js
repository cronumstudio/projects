/**
 * Importing a copy can't take someone past their plan's storage (storage.mb) nor put more files on
 * a task than one can upload to it (MAX_PER_TASK), as uploading can't.
 *
 *   npm test (node --test test/import-limits.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-import-limits-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false',
  PLANS: JSON.stringify({ free: { name: 'Free', 'storage.mb': 0 }, pro: { name: 'Pro' } }),
});
const { suite } = await import('../server/platform.js');
const { accounts } = suite;
const { get, run } = suite.database;
const store = await import('../server/store.js');
const { PROJECTS_DATA } = await import('../server/portable.js');
const { MAX_PER_TASK } = await import('../server/attachments.js');
await import('../server/module.js');

const portability = suite.portabilityFor(PROJECTS_DATA, { version: '1.0.0' });
let counter = 0;
const person = (name, plan = null) => {
  counter += 1;
  const user = accounts.create({ username: `${name}${counter}`, password: `${name}-secret-1`, email: `${name}${counter}@example.com` });
  if (plan) suite.entitlements.grant({ subjectId: user.id, plan });
  return accounts.byId(user.id);
};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);

/** A file as uploads keeps it, with its row: one the plan of then let in. */
function fileOn(task, user) {
  counter += 1;
  const relative = `${user.id}/${counter}-photo.jpg`;
  const absolute = suite.uploads.resolve(relative);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, JPEG);
  run(`INSERT INTO projects_task_files (task_id, user_id, path, name, mime, size) VALUES (?, ?, ?, 'photo.jpg', 'image/jpeg', ?)`,
    task.id, user.id, relative, JPEG.length);
}

/** A copy of a project with one task and `files` photos on it, from someone whose plan let them in. */
async function copyWith(files) {
  const maker = person('maker', 'pro');
  const project = store.createProject(maker.id, { name: `Site ${counter}`, color: '#0e7c86', icon: 'S' });
  const task = store.createTask(project.id, maker.id, { title: 'Photos' });
  for (let i = 0; i < files; i += 1) fileOn(task, maker);
  const file = path.join(DATA_DIR, `copy-${maker.id}.zip`);
  await portability.prepareExport({ scope: 'account', userId: maker.id }).write(fs.createWriteStream(file));
  return file;
}

function filesOnDisk() {
  const root = path.join(DATA_DIR, 'uploads');
  return fs.readdirSync(root, { recursive: true }).filter((name) => fs.statSync(path.join(root, name)).isFile()).length;
}
const refusal = (copy, user) => portability.applyFile(copy, { mode: 'account', user }).then(() => null, (err) => err);

test('a copy over the plan\'s storage is refused, and leaves nothing on disk or in the database', async () => {
  const ana = person('ana');   // Free: 0 MB here
  const copy = await copyWith(1);
  const disk = filesOnDisk();
  const err = await refusal(copy, ana);
  assert.equal(err?.status, 402);
  assert.equal(err.code, 'plan_limit');
  assert.equal(err.extra.feature, 'storage.mb');
  assert.equal(filesOnDisk(), disk);
  assert.equal(get('SELECT COUNT(*) AS n FROM projects_projects WHERE owner_id = ?', ana.id).n, 0);
});

test('a task with more files than one can upload to it is refused; one within it comes in', async () => {
  const bob = person('bob', 'pro');
  const crowded = await copyWith(MAX_PER_TASK + 1);
  const disk = filesOnDisk();
  const err = await refusal(crowded, bob);
  assert.equal(err?.status, 400);
  assert.equal(err.code, 'too_many_files');
  assert.deepEqual(err.extra, { max: MAX_PER_TASK });
  assert.equal(filesOnDisk(), disk);

  assert.equal(await refusal(await copyWith(MAX_PER_TASK), bob), null);
  assert.equal(get('SELECT COUNT(*) AS n FROM projects_task_files WHERE user_id = ?', bob.id).n, MAX_PER_TASK);
});
