/**
 * An offer that goes by itself reaches whoever was only offered the place, live (a card
 * stayed in the sidebar after its project was deleted). Whoever was only offered a place
 * isn't in a project's audience (events.js recipients), so each way an offer goes tells them apart,
 * with the notice the browser reads its offers again on (store.js readsFor: a `project` one): the
 * owner deleting the project (to the trash, then for good), the offer taken back, and the owner's
 * account deleted with the project. Against a temporary database of this process, deleted at the end.
 */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-offers-gone-'));
Object.assign(process.env, { DATA_DIR, HOT_RELOAD: 'false', PLANS: 'cronum-work' });

const { suite } = await import('../server/platform.js');
const { run, get, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const team = await import('../server/team.js');
// The account hooks (an account that goes hands over and takes its projects): registered on import.
await import('../server/module.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

/** Every live notice published, as the suite's channel gets it. */
const told = [];
const publish = suite.live.publish.bind(suite.live);
suite.live.publish = (notice) => {
  told.push(notice);
  return publish(notice);
};
beforeEach(() => { told.length = 0; });

/** Whether `user` heard a notice that reads their offers again (a `project` one, no project named). */
const heardOffers = (user) => told.some((n) => n.data?.type === 'project' && n.data.project_id == null
  && (n.audience || []).includes(user.id));

let names = 0;
const person = (name) => createUser({ username: `${name}${++names}`, display_name: name });
const project = (owner, name) => store.createProject(owner.id, { name, color: '#0e7c86', icon: '🌱' });
const offer = (p, owner, user) => run(
  "INSERT INTO projects_offers (project_id, user_id, role, invited_by, created_at) VALUES (?, ?, 'member', ?, datetime('now'))",
  p.id, user.id, owner.id,
);
const row = (id) => get('SELECT * FROM projects_projects WHERE id = ?', id);

test('the owner deletes the project: whoever was only offered a place is among those told', () => {
  const ana = person('ana');
  const bea = person('bea');
  const p = project(ana, 'Casa');
  offer(p, ana, bea);
  // DELETE /api/projects/:id publishes a `project` notice to this audience (api.js).
  const audience = store.trashProject(row(p.id), ana.id);
  assert.ok(audience.includes(bea.id), 'the one offered a place hears it');
  assert.equal(store.offersFor(bea.id).length, 0, 'and reading the offers again, it is gone');
  // Destroyed for good from the trash: told again.
  store.purgeProject(p.id, ana.id);
  assert.ok(heardOffers(bea), 'purged, a notice that reads the offers again');
});

test('the offer taken back: its account hears it, live', () => {
  const ana = person('ana');
  const bea = person('bea');
  const p = project(ana, 'Jardín');
  offer(p, ana, bea);
  team.takeOut(row(p.id), get('SELECT * FROM users WHERE id = ?', ana.id), bea.id);
  assert.ok(heardOffers(bea), 'a notice that reads the offers again');
  assert.equal(store.offersFor(bea.id).length, 0);
});

test('the owner\'s account deleted with the project: whoever was only offered a place hears it', () => {
  const ana = person('ana');
  const bea = person('bea');
  const p = project(ana, 'Solo');
  offer(p, ana, bea);
  suite.accounts.remove(ana.id);
  assert.equal(row(p.id), undefined, 'the project went with its owner');
  assert.ok(heardOffers(bea), 'a notice that reads the offers again');
  assert.equal(store.offersFor(bea.id).length, 0);
});
