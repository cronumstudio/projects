#!/usr/bin/env node
/**
 * What a host's /admin › Users costs Projects for every account (suite-core usage.js peaksOf):
 * usage(id) and storage(id) one by one, as the host asks a module without the hooks for many,
 * against usageAll(ids) and storageAll(ids). SQL statements and milliseconds (the median of
 * several runs), on a synthetic install in a temporary database deleted at the end; it also
 * checks that both ways answer the same.
 *
 *   node scripts/measure-usage.js [--users 500] [--runs 9]
 */
import { mkdtempSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values: opts } = parseArgs({
  options: {
    users: { type: 'string', default: '500' },
    runs: { type: 'string', default: '9' },
  },
});
const USERS = Number(opts.users);
const RUNS = Number(opts.runs);

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-usage-measure-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { run, tx, createUser } = await import('../server/db.js');
const { createModule } = await import('../server/module.js');
const { usage, storage, usageAll, storageAll } = createModule();

const handle = suite.database.db;
const prepare = handle.prepare;
let statements = 0;
handle.prepare = function counted(sql) {
  statements++;
  return prepare.call(this, sql);
};

// A fixed seed: the same rows on every run.
let seed = 42;
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const pick = (list) => list[Math.floor(random() * list.length)];
const stamp = () => new Date(Date.UTC(2026, 0, 1) + Math.floor(random() * 300 * 86400_000)).toISOString().slice(0, 19).replace('T', ' ');

const people = tx(() => Array.from({ length: USERS }, (_, i) => createUser({ username: `measure${i}` })));
let rows = { projects: 0, tasks: 0, files: 0 };
tx(() => {
  for (const owner of people) {
    // A third have nothing; the rest up to six projects of any status, with tasks made by
    // anyone and files of whoever worked there.
    if (random() < 0.33) continue;
    const projects = 1 + Math.floor(random() * 6);
    for (let p = 0; p < projects; p++) {
      const projectId = Number(run(
        `INSERT INTO projects_projects (owner_id, name, status, created_at, settings) VALUES (?, 'P', ?, ?, '{}')`,
        owner.id, pick(['active', 'active', 'paused', 'done', 'archived']), stamp(),
      ).lastInsertRowid);
      rows.projects++;
      let parent = null;
      const tasks = Math.floor(random() * 40);
      for (let t = 0; t < tasks; t++) {
        const who = random() < 0.7 ? owner : pick(people);
        const at = stamp();
        const taskId = Number(run(
          `INSERT INTO projects_tasks (project_id, parent_id, title, created_by, updated_by, created_at, updated_at)
           VALUES (?, ?, 'T', ?, ?, ?, ?)`, projectId, t % 5 === 0 ? null : parent, who.id, pick(people).id, at, at,
        ).lastInsertRowid);
        rows.tasks++;
        if (t % 5 === 0) parent = taskId;
        if (random() < 0.1) {
          run(`INSERT INTO projects_task_files (task_id, user_id, path, name, mime, size, created_at)
               VALUES (?, ?, ?, 'f.pdf', 'application/pdf', ?, ?)`,
          taskId, who.id, `m/${taskId}.pdf`, Math.floor(random() * 5_000_000), stamp());
          rows.files++;
        }
      }
    }
  }
});

const ids = people.map((p) => p.id);

function measure(fn) {
  const times = [];
  let count = 0;
  let value;
  for (let r = 0; r < RUNS; r++) {
    statements = 0;
    const started = performance.now();
    value = fn();
    times.push(performance.now() - started);
    count = statements;
  }
  times.sort((a, b) => a - b);
  return { value, statements: count, ms: times[Math.floor(times.length / 2)] };
}

const usageOne = measure(() => new Map(ids.map((id) => [id, usage(id)])));
const usageMany = measure(() => usageAll(ids));
const storageOne = measure(() => new Map(ids.map((id) => [id, storage(id)])));
const storageMany = measure(() => storageAll(ids));

assert.deepEqual(usageMany.value, usageOne.value, 'usageAll answers what usage does');
assert.deepEqual(storageMany.value, storageOne.value, 'storageAll answers what storage does');

console.log(`${USERS} accounts, ${rows.projects} projects, ${rows.tasks} tasks, ${rows.files} files; median of ${RUNS} runs\n`);
console.log('| What | Statements | ms |');
console.log('| --- | ---: | ---: |');
for (const [name, m] of [
  [`usage(id) one by one ×${USERS}`, usageOne], [`usageAll(${USERS} ids)`, usageMany],
  [`storage(id) one by one ×${USERS}`, storageOne], [`storageAll(${USERS} ids)`, storageMany],
]) console.log(`| ${name} | ${m.statements} | ${m.ms.toFixed(1)} |`);

suite.database.close();
rmSync(DATA_DIR, { recursive: true, force: true });
