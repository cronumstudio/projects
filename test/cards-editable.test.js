/**
 * Seeing is not changing, for Cronum Work's links: a card of
 * Projects says `editable(user, id)`, and the host lets only whoever may change a task, a phase or
 * a project link it, turn «done together» on, or unlink what others linked. Projects' own rule
 * (requireEdit): its owner, a manager or a member, never a viewer nor someone only offered a place.
 * The provider asked directly, against a temporary database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-editable-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { run, createUser } = await import('../server/db.js');
const { cards } = await import('../server/cards.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const [owner, manager, member, viewer, offered, stranger] = ['owner', 'manager', 'member', 'viewer', 'offered', 'stranger']
  .map((name) => createUser({ username: `editable-${name}`, display_name: name }));

const project = (name, extra = '') => Number(run(
  `INSERT INTO projects_projects (owner_id, name, color, icon, status, sort_order, settings${extra ? ', deleted_at' : ''})
   VALUES (?, ?, '#0e7c86', '📁', 'active', 0, '{}'${extra ? ', ?' : ''})`, owner.id, name, ...(extra ? [extra] : []),
).lastInsertRowid);
const task = (projectId, title, { parent = null, deleted = null } = {}) => Number(run(
  `INSERT INTO projects_tasks (project_id, parent_id, title, status, sort_order, deleted_at) VALUES (?, ?, ?, 'todo', 0, ?)`,
  projectId, parent, title, deleted,
).lastInsertRowid);

const house = project('House');
for (const [who, role] of [[manager, 'manager'], [member, 'member'], [viewer, 'viewer']]) {
  run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', house, who.id, role);
}
run('INSERT INTO projects_offers (project_id, user_id, role) VALUES (?, ?, ?)', house, offered.id, 'member');
const phase = task(house, 'Roof');
const part = task(house, 'Tiles', { parent: phase });
const thrown = task(house, 'Old', { deleted: '2026-11-01 10:00:00' });
const trashed = project('Shed', '2026-11-01 10:00:00');

test('A task, a phase and a project: whoever may change them, and only them', () => {
  for (const [who, may] of [[owner, true], [manager, true], [member, true], [viewer, false], [offered, false], [stranger, false]]) {
    const name = who.display_name;
    assert.equal(cards.task.editable(who, part), may, `${name}: a task`);
    assert.equal(cards.task.editable(who, String(phase)), may, `${name}: a phase, its id as the host gives it`);
    assert.equal(cards.project.editable(who, String(house)), may, `${name}: the project`);
  }
});

test('The viewer still sees what they can\'t change: seeing and changing are two answers', () => {
  assert.notEqual(cards.task.read(viewer, String(part)), null, 'its card');
  assert.notEqual(cards.project.read(viewer, String(house)), null);
  assert.equal(cards.task.read(stranger, String(part)), null, 'someone outside sees nothing, as before');
});

test('In the trash, not there, a strange id or nobody: no', () => {
  assert.equal(cards.task.editable(owner, String(thrown)), false, 'a task in its project\'s trash');
  assert.equal(cards.project.editable(owner, String(trashed)), false, 'a project in the trash');
  assert.equal(cards.task.editable(owner, '999999'), false);
  assert.equal(cards.project.editable(owner, 'abc'), false);
  assert.equal(cards.task.editable(null, String(part)), false, 'nobody signed in');
});
