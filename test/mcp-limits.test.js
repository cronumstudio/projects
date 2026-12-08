/**
 * What one MCP call may ask of the server: every text and list a tool takes
 * has a ceiling the suite enforces before the handler runs (suite-core mcp.js,
 * argumentProblems), and a batch of tasks costs the server once, not once per
 * task — in Cronum Work, where each change of tasks also weighs its links
 * (store.js, withLinks), a batch of thousands used to hold the whole process.
 * Against a temporary database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-mcp-limits-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { all, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const { TOOLS } = await import('../server/mcp-tools.js');
const { argumentProblems } = await import('../server/suite/mcp.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const tool = (name) => TOOLS.find((t) => t.name === name);

/** Every string and array in a schema, with where it is. */
function* leaves(schema, where) {
  if (schema.type === 'string') yield { where, schema };
  if (schema.type === 'array') {
    yield { where, schema };
    yield* leaves(schema.items, `${where}[]`);
  }
  for (const [key, inner] of Object.entries(schema.properties ?? {})) yield* leaves(inner, `${where}.${key}`);
}

test('every text and list a tool takes has a ceiling', () => {
  const open = [];
  for (const t of TOOLS) {
    for (const { where, schema } of leaves(t.inputSchema, t.name)) {
      if (schema.enum) continue;
      if (schema.type === 'string' && typeof schema.maxLength !== 'number') open.push(where);
      if (schema.type === 'array' && typeof schema.maxItems !== 'number') open.push(where);
    }
  }
  assert.deepEqual(open, []);
});

test('the ceilings are the web app\'s', () => {
  const tasks = Array.from({ length: 101 }, (_, i) => ({ title: `t${i}` }));
  assert.ok(argumentProblems(tool('add_tasks').inputSchema, { project: '1', tasks }).length,
    '101 tasks in one call are refused');
  assert.deepEqual(argumentProblems(tool('add_tasks').inputSchema, { project: '1', tasks: tasks.slice(1) }), []);
  assert.ok(argumentProblems(tool('add_task').inputSchema, { project: '1', title: 'x'.repeat(201) }).length);
  assert.ok(argumentProblems(tool('add_task').inputSchema, { project: '1', title: 'x', notes: 'x'.repeat(8001) }).length);
  assert.ok(argumentProblems(tool('create_project').inputSchema, { name: 'x'.repeat(121) }).length);
  assert.ok(argumentProblems(tool('create_project').inputSchema, { name: 'x', description: 'x'.repeat(4001) }).length);
  assert.deepEqual(argumentProblems(tool('add_task').inputSchema,
    { project: '1', title: 'x'.repeat(200), notes: 'x'.repeat(8000) }), []);
});

test('a batch of tasks reads the project a fixed number of times, and says so once', () => {
  const me = createUser({ username: 'limits', display_name: 'Limits' });
  const p = store.createProject(me.id, { name: 'Big', color: '#0e7c86', icon: 'P' });
  const phase = store.createTask(p.id, me.id, { title: 'Phase' });
  store.createTask(p.id, me.id, { title: 'Part', parent_id: phase.id, status: 'done' });

  // What a host gives (suite-core links.js), counting what it is told.
  const told = { changed: [], done: [] };
  const links = {
    changed: (kind, id) => told.changed.push(id),
    done: (kind, id, done) => told.done.push([id, done]),
  };
  const published = [];
  const publish = suite.live.publish;
  suite.links = links;
  suite.live.publish = (message) => published.push(message);

  const handle = suite.database.db;
  const prepare = handle.prepare;
  let wholeReads = 0;
  handle.prepare = function counted(sql) {
    if (/SELECT \* FROM projects_tasks WHERE project_id = \?/.test(sql)) wholeReads++;
    return prepare.call(this, sql);
  };
  try {
    const tasks = Array.from({ length: 100 }, (_, i) => ({ title: `t${i}` }));
    tool('add_tasks').handler(me, { project: String(p.id), phase: `#${phase.id}`, tasks });
  } finally {
    handle.prepare = prepare;
    suite.live.publish = publish;
    delete suite.links;
  }

  const added = all('SELECT title FROM projects_tasks WHERE project_id = ? AND parent_id = ? ORDER BY sort_order',
    p.id, phase.id).map((r) => r.title);
  assert.equal(added.length, 101, 'all of them are there, after the part that was');
  assert.deepEqual(added.slice(1, 4), ['t0', 't1', 't2'], 'in the order given');
  assert.ok(wholeReads <= 4, `the project is read whole ${wholeReads} times for 100 tasks`);
  assert.deepEqual(told.done, [[phase.id, false]], 'the finished phase reopens once, and its links follow');
  assert.equal(published.filter((m) => m.data?.project_id === p.id).length, 1, 'one notice for the batch');
});
