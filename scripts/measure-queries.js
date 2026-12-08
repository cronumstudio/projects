#!/usr/bin/env node
/**
 * How many SQL statements, and how many milliseconds, the heavy reads of Projects take on a
 * large synthetic install: every route and tool is called in this process, through the same
 * router and the same MCP tools the server uses, against a temporary database that is deleted
 * at the end. It only uses what the server exposes, so the same script measures any version.
 *
 *   node scripts/measure-queries.js [--projects 20] [--tasks 300] [--users 50] [--runs 9]
 *                                   [--dump <folder>]
 *
 * --dump writes what each call answered, one file per call, to compare two versions.
 */
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values: opts } = parseArgs({
  options: {
    projects: { type: 'string', default: '20' },
    tasks: { type: 'string', default: '300' },
    users: { type: 'string', default: '50' },
    runs: { type: 'string', default: '9' },
    dump: { type: 'string' },
  },
});
const PROJECTS = Number(opts.projects);
const TASKS = Number(opts.tasks);
const USERS = Number(opts.users);
const RUNS = Number(opts.runs);

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-measure-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { all, get, run, tx, createUser } = await import('../server/db.js');
const { api } = await import('../server/api.js');
const { TOOLS } = await import('../server/mcp-tools.js');
const { cards } = await import('../server/cards.js');

/* ------------------------------ the counter ------------------------------ */

const handle = suite.database.db;
const prepare = handle.prepare;
let statements = 0;
handle.prepare = function counted(sql) {
  statements++;
  return prepare.call(this, sql);
};

/* ---------------------------- synthetic data ---------------------------- */

// A fixed seed: the same rows on every run, so two versions answer about the same install.
let seed = 42;
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const pick = (list) => list[Math.floor(random() * list.length)];
const STAMP = '2026-10-01 09:00:00';
const day = (offset) => new Date(Date.UTC(2026, 9, 1) + offset * 86400000).toISOString().slice(0, 10);

const statementsBefore = statements;
const users = [];
for (let i = 1; i <= USERS; i++) {
  users.push(createUser({ username: `person${i}`, display_name: `Person ${String(i).padStart(2, '0')}` }));
}
const me = users[0];
const PHASE_EVERY = 10;
const projectIds = [];
tx(() => {
  for (let p = 0; p < PROJECTS; p++) {
    // Half of them are mine, the other half someone else's that I manage.
    const owner = p % 2 === 0 ? me : users[1 + (p % (USERS - 1))];
    const { lastInsertRowid: projectId } = run(
      `INSERT INTO projects_projects (owner_id, name, description, color, icon, status, sort_order, settings,
                                      created_at, updated_at)
       VALUES (?, ?, NULL, '#0e7c86', '📁', 'active', ?, '{}', ?, ?)`,
      owner.id, `Project ${p + 1}`, p, STAMP, STAMP,
    );
    projectIds.push(projectId);
    const team = new Set([me.id]);
    while (team.size < 10) team.add(pick(users).id);
    team.delete(owner.id);
    for (const userId of team) {
      run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)',
        projectId, userId, userId === me.id ? 'manager' : pick(['member', 'viewer', 'manager']));
    }
    for (let o = 0; o < 2; o++) {
      const userId = pick(users).id;
      if (team.has(userId) || userId === owner.id) continue;
      run('INSERT OR IGNORE INTO projects_offers (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
        projectId, userId, 'member', STAMP);
    }
    const assignees = [owner.id, ...team];
    let phase = null;
    let previous = null;
    for (let t = 0; t < TASKS; t++) {
      const isPhase = t % PHASE_EVERY === 0;
      const start = Math.floor(random() * 90) - 30;
      const length = 1 + Math.floor(random() * 10);
      const onlyDuration = !isPhase && random() < 0.2;
      const { lastInsertRowid: taskId } = run(
        `INSERT INTO projects_tasks (project_id, parent_id, title, status, start_date, end_date, duration_days,
                                     progress, priority, assignee_id, sort_order, created_by, updated_by,
                                     created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        projectId, isPhase ? null : phase, `${isPhase ? 'Phase' : 'Task'} ${p + 1}.${t + 1}`,
        isPhase ? 'todo' : pick(['todo', 'todo', 'doing', 'waiting', 'done']),
        isPhase || onlyDuration ? null : day(start), isPhase || onlyDuration ? null : day(start + length),
        onlyDuration ? length : null, isPhase ? 0 : Math.floor(random() * 100),
        pick(['none', 'low', 'medium', 'high', 'urgent']), random() < 0.8 ? pick(assignees) : null,
        t, owner.id, owner.id, STAMP, STAMP,
      );
      if (isPhase) {
        phase = taskId;
        previous = null;
        continue;
      }
      if (previous) {
        run('INSERT INTO dependencies (project_id, predecessor_id, successor_id, type, lag_days, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          projectId, previous, taskId, 'FS', 0, STAMP);
      }
      previous = taskId;
      if (t % 7 === 0) {
        run(`INSERT INTO projects_task_files (task_id, user_id, path, name, mime, size, created_at)
             VALUES (?, ?, ?, ?, 'application/pdf', 1000, ?)`, taskId, owner.id, `f/${taskId}.pdf`, `${taskId}.pdf`, STAMP);
      }
    }
  }
});
const seeding = statements - statementsBefore;

/* ------------------------------- the calls ------------------------------- */

const user = get('SELECT * FROM users WHERE id = ?', me.id);

/** A route of api.js, called as the server calls it; → the body it answered. */
async function route(method, url) {
  const { pathname, searchParams } = new URL(url, 'http://projects.test');
  const found = api.match(method, pathname);
  let body = '';
  const res = { writeHead() {}, setHeader() {}, end(chunk) { body = String(chunk ?? ''); } };
  await found.handler({ user, params: found.params, query: searchParams, req: null, res, url: pathname });
  return body;
}

/** An MCP tool, as mcp.js runs it; → its text. */
const tool = async (name, args = {}) => {
  const out = await TOOLS.find((t) => t.name === name).handler(user, args);
  return out.content.map((c) => c.text).join('\n');
};

// Thirty links to tasks of three projects: what a list of Tasks or Notes with links shows.
const linked = all(`SELECT id FROM projects_tasks WHERE project_id IN (?, ?, ?) ORDER BY id`,
  projectIds[0], projectIds[1], projectIds[2]).filter((_, i) => i % 30 === 1).map((r) => String(r.id));
const cardsOf = async () => {
  const provider = cards.task;
  if (provider.readMany) {
    const found = provider.readMany(user, linked);
    return JSON.stringify(linked.map((id) => (found.has(id) ? found.get(id) : provider.read(user, id))));
  }
  return JSON.stringify(linked.map((id) => provider.read(user, id)));
};

const first = projectIds[0];
const CALLS = [
  ['GET /api/projects', () => route('GET', '/api/projects')],
  ['GET /api/bootstrap', () => route('GET', '/api/bootstrap')],
  ['GET /api/overview', () => route('GET', '/api/overview')],
  ['GET /api/projects/:id', () => route('GET', `/api/projects/${first}`)],
  ['GET /api/projects/:id/tasks', () => route('GET', `/api/projects/${first}/tasks`)],
  ['GET /api/next', () => route('GET', '/api/next')],
  ['MCP list_projects', () => tool('list_projects')],
  ['MCP list_people', () => tool('list_people')],
  ['MCP next_tasks', () => tool('next_tasks')],
  ['MCP get_project', () => tool('get_project', { project: `#${first}` })],
  ['MCP whats_blocking "#59"', () => tool('whats_blocking', { task: '#59' })],
  ['MCP update_task "#59"', () => tool('update_task', { task: '#59', progress: 40 })],
  [`30 link cards (${cards.task.readMany ? 'readMany' : 'read × 30'})`, () => cardsOf()],
];

if (opts.dump) mkdirSync(opts.dump, { recursive: true });
const rows = [];
for (const [name, call] of CALLS) {
  const answer = await call();   // warm: the statements SQLite prepares the first time
  if (opts.dump) writeFileSync(path.join(opts.dump, `${name.replace(/[^\w]+/g, '_')}.txt`), answer);
  const before = statements;
  await call();
  const count = statements - before;
  // The fastest run and the median of this process's CPU: the least the other programs of
  // the machine weigh on them.
  const wall = [];
  const cpu = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = process.hrtime.bigint();
    const c0 = process.cpuUsage();
    await call();
    const { user: u, system } = process.cpuUsage(c0);
    wall.push(Number(process.hrtime.bigint() - t0) / 1e6);
    cpu.push((u + system) / 1000);
  }
  wall.sort((a, b) => a - b);
  cpu.sort((a, b) => a - b);
  rows.push({
    call: name,
    statements: count,
    'fastest ms': Number(wall[0].toFixed(1)),
    'median CPU ms': Number(cpu[Math.floor(cpu.length / 2)].toFixed(1)),
  });
}

console.log(`${PROJECTS} projects × ${TASKS} tasks, ${USERS} people (seeded with ${seeding} statements)`);
console.table(rows);

suite.database.close();
rmSync(DATA_DIR, { recursive: true, force: true });
