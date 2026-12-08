/**
 * How many SQL statements the heavy reads take: a fixed number however many projects,
 * tasks and people there are, and the same answers as reading each project alone.
 * Against a temporary database of this process, deleted at the end.
 * (scripts/measure-queries.js measures the same on a large install, with times.)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-queries-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { all, get, run, tx, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const { resolveTaskRef } = await import('../server/resolve.js');
const { TOOLS } = await import('../server/mcp-tools.js');
const { cards } = await import('../server/cards.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

/* ------------------------------ the counter ------------------------------ */

const handle = suite.database.db;
const prepare = handle.prepare;
let seen = null;
handle.prepare = function counted(sql) {
  seen?.push(sql);
  return prepare.call(this, sql);
};

/** The same answer once it is JSON, as the browser and the MCP get it. */
const same = (actual, expected, message) =>
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), message);

/** The statements `fn` prepares, and what it returned. */
function counting(fn) {
  seen = [];
  try {
    const value = fn();
    return { value, statements: seen };
  } finally {
    seen = null;
  }
}

/* ------------------------------ the install ------------------------------ */

const people = [];
for (let i = 1; i <= 12; i++) people.push(createUser({ username: `queries${i}`, display_name: `Person ${i}` }));
const me = people[0];

/** A project of mine with phases, tasks with an assignee, dependencies, a file and an offer. */
function addProject(n, tasks = 40) {
  return tx(() => {
    const { lastInsertRowid: projectId } = run(
      `INSERT INTO projects_projects (owner_id, name, color, icon, status, sort_order, settings)
       VALUES (?, ?, '#0e7c86', '📁', 'active', ?, '{}')`, me.id, `Queries ${n}`, n,
    );
    for (const u of people.slice(1, 6)) {
      run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', projectId, u.id, 'member');
    }
    run('INSERT INTO projects_offers (project_id, user_id, role) VALUES (?, ?, ?)', projectId, people[6 + (n % 6)].id, 'viewer');
    let phase = null;
    let previous = null;
    for (let t = 0; t < tasks; t++) {
      const isPhase = t % 8 === 0;
      const start = new Date(Date.UTC(2026, 9, 1 + (t % 20))).toISOString().slice(0, 10);
      const { lastInsertRowid: taskId } = run(
        `INSERT INTO projects_tasks (project_id, parent_id, title, status, start_date, end_date, duration_days,
                                     assignee_id, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        projectId, isPhase ? null : phase, `Item ${n}.${t}`, t % 5 === 0 ? 'done' : 'todo',
        isPhase || t % 6 === 0 ? null : start, isPhase || t % 6 === 0 ? null : start,
        t % 6 === 0 && !isPhase ? 3 : null, isPhase ? null : people[t % 6].id, t,
      );
      if (isPhase) {
        phase = taskId;
        previous = null;
        continue;
      }
      if (previous) {
        run('INSERT INTO dependencies (project_id, predecessor_id, successor_id) VALUES (?, ?, ?)', projectId, previous, taskId);
      }
      if (t === 3) {
        run(`INSERT INTO projects_task_files (task_id, user_id, path, name, mime, size)
             VALUES (?, ?, ?, 'plan.pdf', 'application/pdf', 10)`, taskId, me.id, `q/${taskId}.pdf`);
      }
      previous = taskId;
    }
    return projectId;
  });
}

const projectIds = [1, 2, 3].map((n) => addProject(n));
const user = get('SELECT * FROM users WHERE id = ?', me.id);
const tool = (name, args = {}) => TOOLS.find((t) => t.name === name).handler(user, args).content[0].text;

/** Each project read and serialized alone, as every list did before. */
const oneByOne = () => store.visibleProjects(me.id).map((p) => store.serializeProject(p, me.id));

/* -------------------------------- the tests ------------------------------ */

test('The list of projects reads a fixed number of statements, however many projects there are', () => {
  const three = counting(() => store.listProjects(me.id));
  assert.equal(three.value.length, 3);
  same(three.value, oneByOne(), 'the same projects as serializing each one alone');
  addProject(4);
  addProject(5);
  const five = counting(() => store.listProjects(me.id));
  assert.equal(five.value.length, 5);
  assert.equal(five.statements.length, three.statements.length, five.statements.join('\n'));
  assert.ok(five.statements.length <= 8, `${five.statements.length} statements`);
  // Its tasks' files and people aren't shown in the list, so they aren't read.
  assert.ok(!five.statements.some((sql) => /projects_task_files|FROM users\b/.test(sql)), five.statements.join('\n'));
  projectIds.push(...store.visibleProjectIds(me.id).filter((id) => !projectIds.includes(id)));
});

test('The overview reads every project, its tasks, files and people at once', () => {
  const { value, statements } = counting(() => store.projectsOverview(me.id));
  assert.equal(value.length, projectIds.length);
  assert.ok(statements.length <= 10, `${statements.length} statements:\n${statements.join('\n')}`);
  assert.equal(statements.filter((sql) => /FROM users\b/.test(sql)).length, 1, 'the people of every task, once');
  // The same as each project's tasks and dependencies read alone.
  for (const p of value) {
    same(p.tasks, store.serializeTasks(store.getProjectTasks(p.id)));
    same(p.dependencies, store.listDependencies(p.id));
  }
  assert.ok(value.some((p) => p.tasks.some((t) => t.files.length)), 'the files travel with their task');
  assert.ok(value[0].tasks.some((t) => t.assignee?.display_name), 'and the people they are assigned to');
});

test('Serializing a project\'s tasks reads only their people, once', () => {
  const tasks = store.getProjectTasks(projectIds[0]);
  const { value, statements } = counting(() => store.serializeTasks(tasks));
  assert.equal(statements.length, 1);
  assert.match(statements[0], /FROM users WHERE id IN/);
  same(value, tasks.map((t) => store.serializeTask(t)));
});

test('A project with its tasks given isn\'t derived again', () => {
  const project = get('SELECT * FROM projects_projects WHERE id = ?', projectIds[0]);
  const tasks = store.getProjectTasks(project.id);
  const { value, statements } = counting(() => store.serializeProject(project, me.id, { tasks }));
  assert.ok(!statements.some((sql) => /FROM projects_tasks|FROM dependencies/.test(sql)), statements.join('\n'));
  same(value, store.serializeProject(project, me.id));
});

test('list_people reads who is in each project without deriving any of them', () => {
  const { value, statements } = counting(() => tool('list_people'));
  assert.ok(statements.length <= 4, `${statements.length} statements`);
  assert.ok(!statements.some((sql) => /projects_tasks|dependencies/.test(sql)), statements.join('\n'));
  assert.match(value, /Person 2 \(queries2\) — in Queries 1, Queries 2/);
});

test('A task named by its #id derives only its own project', () => {
  const target = all('SELECT id FROM projects_tasks WHERE project_id = ? ORDER BY id', projectIds[1])[7].id;   // open, with dates
  const { value, statements } = counting(() => resolveTaskRef(me.id, `#${target}`));
  assert.equal(value.id, target);
  assert.equal(value.project.id, projectIds[1]);
  assert.ok(statements.length <= 8, `${statements.length} statements`);
  const derived = store.getProjectTasks(projectIds[1]).find((t) => t.id === target);
  same({ ...value, project: undefined }, { ...derived, project: undefined });
  // By title, every project is still searched, read at once.
  run("UPDATE projects_tasks SET title = 'Plumbing' WHERE id = ?", target);
  const byTitle = counting(() => resolveTaskRef(me.id, 'plumbing'));
  assert.equal(byTitle.value.id, target);
  assert.ok(byTitle.statements.length <= 8, `${byTitle.statements.length} statements`);
});

test('Thirty link cards are read at once, with the same answers as one by one', () => {
  const ids = all('SELECT id FROM projects_tasks WHERE project_id IN (?, ?, ?) ORDER BY id',
    ...projectIds.slice(0, 3)).filter((_, i) => i % 4 === 1).slice(0, 30).map((r) => String(r.id));
  assert.equal(ids.length, 30);
  const stranger = get('SELECT * FROM users WHERE id = ?', people[11].id);
  for (const who of [user, stranger, null]) {
    const asked = [...ids, '999999', 'x'];
    const { value, statements } = counting(() => cards.task.readMany(who, asked));
    assert.ok(statements.length <= 5, `${statements.length} statements:\n${statements.join('\n')}`);
    for (const id of asked) {
      if (value.has(id)) same(value.get(id), cards.task.read(who, id), id);
    }
    assert.ok(!value.has('x'), 'what read() reads its own way is left to read()');
  }
  const projects = cards.project.readMany(user, [...projectIds.map(String), '999999']);
  assert.equal(projects.size, projectIds.length + 1);
  for (const [id, card] of projects) same(card, cards.project.read(user, id));
});

test('The dependencies of a project are read through their own index', () => {
  const plan = all('EXPLAIN QUERY PLAN SELECT * FROM dependencies WHERE project_id = ?', projectIds[0])
    .map((r) => r.detail).join(' ');
  assert.match(plan, /idx_deps_project/);
});

test('Reordering writes at most the siblings there are, however long the list that asks', () => {
  const projectId = projectIds[0];
  const siblings = all('SELECT id FROM projects_tasks WHERE project_id = ? AND parent_id IS NULL ORDER BY sort_order', projectId)
    .map((r) => r.id);
  assert.ok(siblings.length >= 3);
  const reversed = [...siblings].reverse();
  // A megabyte of JSON is some 500,000 ids, each of them a write until now and the server stopped.
  const asked = [...Array(100_000).fill(reversed[0]), ...reversed, 'x', 999_999_999, ...Array(100_000).fill(reversed[1])];
  const { statements } = counting(() => store.reorderTasks(projectId, null, asked));
  assert.ok(statements.length <= siblings.length + 3, `${statements.length} statements for ${siblings.length} siblings`);
  assert.deepEqual(
    all('SELECT id FROM projects_tasks WHERE project_id = ? AND parent_id IS NULL ORDER BY sort_order', projectId).map((r) => r.id),
    reversed, 'in the order asked, each id where it first appears',
  );
  const again = counting(() => store.reorderTasks(projectId, null, reversed));
  assert.ok(again.statements.length <= 3, `already in order, ${again.statements.length} statements`);
});

test('Opening the app writes nothing unless a place waits under the person\'s address', () => {
  const someone = people[11];
  run("UPDATE users SET email = 'claim@example.test', email_verified_at = datetime('now') WHERE id = ?", someone.id);
  // /api/bootstrap asks on every start: with nothing waiting, it only looks.
  const idle = counting(() => store.claimAddressOffers(someone.id));
  assert.ok(!idle.statements.some((sql) => /^\s*INSERT/i.test(sql)), idle.statements.join('\n'));
  // A place offered to that address before: it becomes theirs to answer.
  run(`INSERT INTO projects_address_offers (project_id, email, role, invited_by)
       VALUES (?, 'claim@example.test', 'member', ?)`, projectIds[0], me.id);
  const claiming = counting(() => store.claimAddressOffers(someone.id));
  assert.ok(claiming.statements.some((sql) => /INSERT OR IGNORE INTO projects_offers/.test(sql)), claiming.statements.join('\n'));
  assert.ok(get('SELECT 1 AS x FROM projects_offers WHERE project_id = ? AND user_id = ?', projectIds[0], someone.id));
});
