/**
 * What the app's screens accept, a copy and the assistant's tools accept too: a copy is a file
 * anyone can write, and a title of a hundred thousand characters, a colour that isn't one, or a
 * state or priority the app never wrote came in as they were and travelled in every list, offer
 * and notice. The import cuts text where the screens stop (title 200, notes 8000, name 120,
 * description 4000, icon 8) and leaves out what isn't one of the app's (the column's default
 * instead); update_task keeps a title, as the app does.
 *
 *   npm test (node --test test/copy-limits.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-copy-limits-'));
Object.assign(process.env, { DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false' });
const { suite } = await import('../server/platform.js');
const { accounts } = suite;
const { get, all, run } = suite.database;
const store = await import('../server/store.js');
const { PROJECTS_DATA } = await import('../server/portable.js');
const { TOOLS } = await import('../server/mcp-tools.js');
const { ResolveError } = await import('../server/resolve.js');
await import('../server/module.js');

after(() => {
  suite.database.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const portability = suite.portabilityFor(PROJECTS_DATA, { version: '1.0.0' });
let counter = 0;
const person = (name) => {
  counter += 1;
  const user = accounts.create({ username: `${name}${counter}`, password: `${name}-secret-1`, email: `${name}${counter}@example.com` });
  return accounts.byId(user.id);
};
const LONG = 'x'.repeat(100_000);

test('an edited copy comes in within what the app accepts: text cut, colours and states the app’s', async () => {
  const maker = person('maker');
  const project = store.createProject(maker.id, { name: 'Site', color: '#0e7c86', icon: 'S' });
  const task = store.createTask(project.id, maker.id, { title: 'Walls', notes: 'paint' });
  const fine = store.createTask(project.id, maker.id, { title: 'Roof', notes: 'tiles', priority: 'high' });
  // As a copy written by hand would have them: the rows edited past the app's checks.
  run(`UPDATE projects_projects SET name = ?, description = ?, icon = ?, color = 'red', status = 'banana' WHERE id = ?`,
    LONG, LONG, '🏗️🏗️🏗️🏗️🏗️🏗️', project.id);
  run(`UPDATE projects_tasks SET title = ?, notes = ?, status = 'later', priority = 'urgentissimo' WHERE id = ?`, LONG, LONG, task.id);
  const file = path.join(DATA_DIR, `copy-${maker.id}.zip`);
  await portability.prepareExport({ scope: 'account', userId: maker.id }).write(fs.createWriteStream(file));

  const ana = person('ana');
  await portability.applyFile(file, { mode: 'account', user: ana });
  const mine = get('SELECT * FROM projects_projects WHERE owner_id = ?', ana.id);
  assert.equal(mine.name.length, 120);
  assert.equal(mine.description.length, 4000);
  assert.ok(mine.icon.length <= 8, 'an icon of 8 at most');
  assert.equal(mine.color, '#0e7c86', 'not a colour: the default');
  assert.equal(mine.status, 'active', 'not a state of the app’s: the default');
  const tasks = all('SELECT * FROM projects_tasks WHERE project_id = ? ORDER BY id', mine.id);
  assert.equal(tasks[0].title.length, 200);
  assert.equal(tasks[0].notes.length, 8000);
  assert.equal(tasks[0].status, 'todo');
  assert.equal(tasks[0].priority, 'none');
  // What the app wrote comes in as it was.
  assert.deepEqual([tasks[1].title, tasks[1].notes, tasks[1].priority, tasks[1].status], ['Roof', 'tiles', 'high', fine.status]);
  // The read of the project works with them.
  assert.equal(store.getProjectTasks(mine.id).length, 2);
});

test('update_task keeps a title: one of spaces is refused, as the app refuses it', () => {
  const me = person('me');
  const project = store.createProject(me.id, { name: 'Plan', color: '#0e7c86', icon: 'P' });
  const task = store.createTask(project.id, me.id, { title: 'Draft' });
  const update = TOOLS.find((t) => t.name === 'update_task').handler;
  assert.throws(() => update(me, { task: `#${task.id}`, title: '   ' }), (err) => err instanceof ResolveError && /title/i.test(err.message));
  assert.equal(get('SELECT title FROM projects_tasks WHERE id = ?', task.id).title, 'Draft', 'nothing written');
  assert.match(update(me, { task: `#${task.id}`, title: '  Final  ' }).content[0].text, /Final/);
  assert.equal(get('SELECT title FROM projects_tasks WHERE id = ?', task.id).title, 'Final');
});
