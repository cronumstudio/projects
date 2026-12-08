/**
 * Someone leaves and their shared projects pass to their teams through the suite's common
 * hand-over (store.js handOverSharedProjects, suite-core ownership.handOver): a manager before a member before a
 * viewer, the longest in it first, an account in use before a disabled one; the heir's place says
 * owner and the leaving one's goes; dated from then, so the heir's plan doesn't sweep at once what
 * a plan that keeps more had kept; its public page off; the offers by address still waiting, their
 * addresses masked to the heir. Against a temporary database of this process,
 * with the suite's plans (PLANS=cronum-work: Free keeps 90 days), deleted at the end.
 *
 *   npm test (node --test test/hand-over.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-hand-over-'));
Object.assign(process.env, { DATA_DIR, HOT_RELOAD: 'false', PLANS: 'cronum-work', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });

const { suite } = await import('../server/platform.js');
const { run, get, all, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const team = await import('../server/team.js');
const pub = await import('../server/public-page.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

let names = 0;
const person = (name) => {
  const user = createUser({ username: `${name}${++names}`, display_name: name });
  run("UPDATE users SET email = ?, email_verified_at = datetime('now') WHERE id = ?", `${name}${names}@example.test`, user.id);
  return get('SELECT * FROM users WHERE id = ?', user.id);
};
const project = (owner, name) => store.createProject(owner.id, { name, color: '#0e7c86', icon: '🌱' });
/** A place in the team, joined `daysAgo` days ago. */
const join = (p, user, role, daysAgo) => run(
  "INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, ?, datetime('now', ?))",
  p.id, user.id, role, `-${daysAgo} days`,
);
const row = (id) => get('SELECT * FROM projects_projects WHERE id = ?', id);
const placeOf = (p, user) => get('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?', p.id, user.id)?.role ?? null;

test('a manager before a member before a viewer, the longest in it first; the heir owns it from now', () => {
  const ana = person('ana');
  const vic = person('vic');
  const mem = person('mem');
  const man = person('man');
  const p = project(ana, 'Order');
  join(p, vic, 'viewer', 30);
  join(p, mem, 'member', 20);
  join(p, man, 'manager', 10);
  pub.openPublic(ana.id, p.id);
  assert.ok(row(p.id).public_token);

  const before = Date.now();
  assert.deepEqual(store.handOverSharedProjects(ana.id), [p.id]);
  const now = row(p.id);
  assert.equal(now.owner_id, man.id, 'the manager, who joined last');
  assert.equal(placeOf(p, man), 'owner');
  assert.equal(placeOf(p, ana), null, 'the leaving one’s place goes');
  assert.equal(placeOf(p, mem), 'member');
  assert.ok(Date.parse(now.owner_since) >= before - 1000, 'dated from the hand-over');
  assert.equal(now.public_token, null, 'its page off');

  // Without a manager, the member who joined first; without either, the viewer.
  const bea = person('bea');
  const m1 = person('m1');
  const m2 = person('m2');
  const v = person('v');
  const q = project(bea, 'Members');
  join(q, m2, 'member', 5);
  join(q, m1, 'member', 15);
  join(q, v, 'viewer', 40);
  store.handOverSharedProjects(bea.id);
  assert.equal(row(q.id).owner_id, m1.id);
  const cid = person('cid');
  const only = person('only');
  const r = project(cid, 'Viewers');
  join(r, only, 'viewer', 1);
  store.handOverSharedProjects(cid.id);
  assert.equal(row(r.id).owner_id, only.id);
});

test('an account in use before a disabled one, which inherits only when nobody else is there', () => {
  const ana = person('ana');
  const off = person('off');
  const on = person('on');
  const p = project(ana, 'Disabled');
  join(p, off, 'manager', 30);
  join(p, on, 'viewer', 1);
  run("UPDATE users SET disabled_at = datetime('now') WHERE id = ?", off.id);
  store.handOverSharedProjects(ana.id);
  assert.equal(row(p.id).owner_id, on.id);
  assert.equal(placeOf(p, off), 'manager', 'who was disabled keeps their place');

  const bea = person('bea');
  const alone = person('alone');
  const q = project(bea, 'Nobody else');
  join(q, alone, 'member', 3);
  run("UPDATE users SET disabled_at = datetime('now') WHERE id = ?", alone.id);
  store.handOverSharedProjects(bea.id);
  assert.equal(row(q.id).owner_id, alone.id, 'better theirs than gone');

  // Someone only offered a place never inherits.
  const cid = person('cid');
  const offered = person('offered');
  const r = project(cid, 'Offered');
  store.offerMember(r.id, cid.id, offered.id, 'manager');
  assert.deepEqual(store.handOverSharedProjects(cid.id), []);
  assert.equal(row(r.id).owner_id, cid.id);
});

test('the heir’s plan counts its days from the hand-over: trash and finished projects', () => {
  const ana = person('ana');
  const ben = person('ben');
  const p = project(ana, 'Old trash');
  join(p, ben, 'member', 200);
  const old = store.createTask(p.id, ana.id, { title: 'Thrown long ago' });
  store.deleteTask(old.id, ana.id);
  run("UPDATE projects_tasks SET deleted_at = datetime('now', '-120 days') WHERE id = ?", old.id);
  const done = project(ana, 'Finished long ago');
  join(done, ben, 'member', 200);
  run("UPDATE projects_projects SET status = 'done', finished_at = datetime('now', '-200 days'), warned_at = datetime('now', '-30 days') WHERE id = ?", done.id);

  store.handOverSharedProjects(ana.id);
  assert.equal(row(done.id).warned_at, null, 'the notice went to who left: the heir gets their own');
  const swept = store.sweep();
  assert.equal(store.trashOf(row(p.id), ben.id).tasks.length, 1, 'kept: Ben has had it for less than his 90 days');
  assert.ok(row(done.id), 'not deleted');
  assert.equal(row(done.id).warned_at, null, 'nor warned yet');
  assert.equal(swept.projects, 0);

  // 85 days on: the week's notice; 91 days on, the trash goes, and a week after the notice, the project.
  run("UPDATE projects_projects SET owner_since = ? WHERE id IN (?, ?)", new Date(Date.now() - 85 * 86400000).toISOString(), p.id, done.id);
  store.sweep();
  assert.ok(row(done.id).warned_at, 'warned now');
  assert.equal(store.trashOf(row(p.id), ben.id).tasks.length, 1);
  run("UPDATE projects_projects SET owner_since = ?, warned_at = ? WHERE id IN (?, ?)",
    new Date(Date.now() - 91 * 86400000).toISOString(), new Date(Date.now() - 8 * 86400000).toISOString(), p.id, done.id);
  store.sweep();
  assert.equal(store.trashOf(row(p.id), ben.id).tasks.length, 0);
  assert.equal(row(done.id), undefined);
});

test('offers by address survive the hand-over; the heir sees them masked and can take them back', () => {
  const ana = person('ana');
  const bea = person('bea');
  const p = project(ana, 'Offers');
  join(p, bea, 'manager', 10);
  store.offerAddress(p.id, ana.id, 'xavier@elsewhere.test', 'member');
  store.offerAddress(p.id, bea.id, 'yolanda@elsewhere.test', 'viewer');
  const addresses = (viewer) => team.teamOf(p.id, viewer.id).shares.filter((s) => s.user.id < 0)
    .map((s) => [s.user.name, s.user.email]).sort();
  // Each sees whole the addresses they typed, and masked the others'.
  assert.deepEqual(addresses(ana), [['xavier@elsewhere.test', 'xavier@elsewhere.test'], ['y•••@elsewhere.test', 'y•••@elsewhere.test']]);
  assert.deepEqual(addresses(bea), [['x•••@elsewhere.test', 'x•••@elsewhere.test'], ['yolanda@elsewhere.test', 'yolanda@elsewhere.test']]);
  const settings = team.sharingOf(bea.id).mine.find((m) => m.id === p.id).people.filter((s) => s.user.id < 0).map((s) => s.user.name).sort();
  assert.deepEqual(settings, ['x•••@elsewhere.test', 'yolanda@elsewhere.test'], 'Settings › Sharing the same');

  store.handOverSharedProjects(ana.id);
  run('DELETE FROM users WHERE id = ?', ana.id);
  assert.equal(row(p.id).owner_id, bea.id);
  const waiting = all('SELECT email, invited_by FROM projects_address_offers WHERE project_id = ? ORDER BY email', p.id).map((r) => ({ ...r }));
  assert.deepEqual(waiting, [{ email: 'xavier@elsewhere.test', invited_by: null }, { email: 'yolanda@elsewhere.test', invited_by: bea.id }]);
  assert.deepEqual(addresses(bea), [['x•••@elsewhere.test', 'x•••@elsewhere.test'], ['yolanda@elsewhere.test', 'yolanda@elsewhere.test']]);

  // Xavier signs up: the offer comes from the project's owner now, who sees it and may take it back.
  const xavier = createUser({ username: 'xavier', display_name: 'Xavier' });
  run("UPDATE users SET email = 'xavier@elsewhere.test', email_verified_at = datetime('now') WHERE id = ?", xavier.id);
  store.claimAddressOffers(xavier.id);
  const [offer] = store.offersFor(xavier.id);
  assert.equal(offer.from.id, bea.id);
  const masked = team.teamOf(p.id, bea.id).shares.find((s) => s.user.name === 'x•••@elsewhere.test');
  team.withdrawAddressOffer(p.id, bea, -masked.user.id);
  assert.deepEqual(store.offersFor(xavier.id), [], 'withdrawn, the account’s offer behind it too');
});
