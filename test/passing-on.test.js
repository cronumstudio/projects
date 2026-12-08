/**
 * What "replace" says it will pass on: what is really shared, by the
 * name its people know it by, and nothing of what would go with its owner anyway.
 *
 *   npm test (node --test test/passing-on.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-passing-on-'));
Object.assign(process.env, { BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { suite } = await import('../server/platform.js');
const { accounts } = suite;
const { get, run } = suite.database;
const store = await import('../server/store.js');
const { PROJECTS_DATA } = await import('../server/portable.js');

const person = (name) => accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com`, displayName: name });

test('it names what is shared and accepted, the same set the hand-over takes', () => {
  const ana = person('ana');
  const ben = person('ben');
  const shared = store.createProject(ana.id, { name: 'Shared', color: '#0e7c86', icon: 'S' }).id;
  store.createProject(ana.id, { name: 'Mine', color: '#0e7c86', icon: 'M' });
  run("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, 'member')", shared, ben.id);
  assert.deepEqual(store.passingOn(ana.id), ['Shared']);
  assert.equal(PROJECTS_DATA.shared, store.passingOn, 'the declaration says it');
  assert.deepEqual(store.handOverSharedProjects(ana.id).length, 1, 'what it named is what passes on');
  assert.deepEqual(store.passingOn(ana.id), [], 'and then nothing is left to pass on');
});
