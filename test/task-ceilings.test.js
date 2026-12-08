/**
 * Creating tasks keeps to the same ceilings as the imports (store.js, MAX_TASKS_PER_PROJECT and
 * MAX_TASKS_PER_ACCOUNT, those in the trash included): createTask and createTasks, so the API
 * route, the MCP tools add_task and add_tasks and "Add to Projects" all refuse with
 * `too_many_tasks`, and a refused batch leaves nothing behind. In a shared project the tasks
 * count for the account of its owner, whoever adds them.
 * Against a temporary database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-task-ceilings-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { run, get, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const { cards } = await import('../server/cards.js');
const { tools, describeError } = await import('../server/mcp.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const { MAX_TASKS_PER_PROJECT, MAX_TASKS_PER_ACCOUNT } = store;
const ana = createUser({ username: 'ana', display_name: 'Ana' });
const bea = createUser({ username: 'bea', display_name: 'Bea' });
const tool = (name) => tools.find((t) => t.name === name);

const refusal = (fn) => {
  try {
    fn();
    return null;
  } catch (err) {
    return err;
  }
};
const tasksIn = (projectId) => get('SELECT COUNT(*) AS n FROM projects_tasks WHERE project_id = ?', projectId).n;

/** `count` tasks straight into the table, in the trash or not. */
function fill(projectId, userId, count, { trashed = false } = {}) {
  run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO projects_tasks (project_id, title, created_by, updated_by, deleted_at)
       SELECT ?, 'Filler', ?, ?, ${trashed ? "datetime('now')" : 'NULL'} FROM n`, count, projectId, userId, userId);
}

test('a project takes new tasks up to its ceiling, trash included, and not one past it', () => {
  const p = store.createProject(ana.id, { name: 'Office move', color: '#0e7c86', icon: 'O' });
  fill(p.id, ana.id, MAX_TASKS_PER_PROJECT - 3, { trashed: true });

  // A batch that would pass it is refused whole.
  const batch = refusal(() => store.createTasks(p.id, ana.id, [{ title: 'A' }, { title: 'B' }, { title: 'C' }, { title: 'D' }]));
  assert.equal(batch?.status, 400);
  assert.equal(batch.code, 'too_many_tasks');
  assert.deepEqual(batch.extra, { project: MAX_TASKS_PER_PROJECT, account: MAX_TASKS_PER_ACCOUNT });
  assert.equal(tasksIn(p.id), MAX_TASKS_PER_PROJECT - 3);

  // One that fits goes in.
  assert.equal(store.createTasks(p.id, ana.id, [{ title: 'A' }, { title: 'B' }]).length, 2);
  assert.ok(store.createTask(p.id, ana.id, { title: 'C' }).id);
  assert.equal(tasksIn(p.id), MAX_TASKS_PER_PROJECT);

  // Full: the route's createTask, "Add to Projects" and both MCP tools are refused.
  assert.equal(refusal(() => store.createTask(p.id, ana.id, { title: 'D' }))?.code, 'too_many_tasks');
  assert.equal(refusal(() => cards.task.create(ana, { title: 'D', place: p.id }))?.code, 'too_many_tasks');
  const one = refusal(() => tool('add_task').handler(ana, { project: String(p.id), title: 'D' }));
  assert.equal(one?.code, 'too_many_tasks');
  const many = refusal(() => tool('add_tasks').handler(ana, { project: String(p.id), tasks: [{ title: 'D' }] }));
  assert.equal(many?.code, 'too_many_tasks');
  assert.match(String(describeError(many)), /no room for more tasks/);
  assert.equal(tasksIn(p.id), MAX_TASKS_PER_PROJECT);
});

test('the account\'s other projects count, and a shared project counts for its owner', () => {
  const carl = createUser({ username: 'carl', display_name: 'Carl' });
  const old = store.createProject(carl.id, { name: 'Archive', color: '#0e7c86', icon: 'A' });
  fill(old.id, carl.id, MAX_TASKS_PER_PROJECT, { trashed: true });
  for (let i = 1; i < MAX_TASKS_PER_ACCOUNT / MAX_TASKS_PER_PROJECT; i += 1) {
    const more = store.createProject(carl.id, { name: `Archive ${i}`, color: '#0e7c86', icon: 'A' });
    fill(more.id, carl.id, i === 1 ? MAX_TASKS_PER_PROJECT - 1 : MAX_TASKS_PER_PROJECT);
  }
  assert.equal(store.tasksOwnedBy(carl.id), MAX_TASKS_PER_ACCOUNT - 1);

  // A new, empty project of Carl's shared with Bea: one task fits, the next doesn't, whoever adds it.
  const shared = store.createProject(carl.id, { name: 'Studio', color: '#0e7c86', icon: 'S' });
  run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', shared.id, bea.id, 'member');
  assert.equal(refusal(() => store.createTasks(shared.id, bea.id, [{ title: 'Mix' }, { title: 'Master' }]))?.code, 'too_many_tasks');
  assert.ok(store.createTask(shared.id, bea.id, { title: 'Mix' }).id);
  assert.equal(refusal(() => store.createTask(shared.id, bea.id, { title: 'Master' }))?.code, 'too_many_tasks');
  assert.equal(refusal(() => store.createTask(shared.id, carl.id, { title: 'Master' }))?.code, 'too_many_tasks');
  assert.equal(store.tasksOwnedBy(carl.id), MAX_TASKS_PER_ACCOUNT);

  // Bea's own account is not Carl's: her projects still take tasks.
  const hers = store.createProject(bea.id, { name: 'Hers', color: '#0e7c86', icon: 'H' });
  assert.ok(store.createTask(hers.id, bea.id, { title: 'Plan' }).id);
});
