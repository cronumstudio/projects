/**
 * The grouped notices (notices.js): «assigned» and «unblocked» wait for more under their kind,
 * person, project and whoever made the change, 25 s from the last one (NOTICE_DELAY_MS when the
 * install sets it: the smoke test's 500 ms); then one notice says what is still true. Stopping
 * sends what waits (flushNotices).
 *
 * In this process on a throwaway database, with node:test's clock and the suite's push replaced
 * by one that keeps what would be sent.
 */
import test, { after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-grouped-notices-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';
delete process.env.NOTICE_DELAY_MS;

const { suite } = await import('../server/platform.js');
const { run, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const notices = await import('../server/notices.js');

const push = suite.push;
const sent = [];
/** Who has a device: everyone unless a test takes it away. */
const withoutDevice = new Set();
suite.push = {
  ...push,
  subscriptionsOf: (ids) => ids.filter((id) => !withoutDevice.has(Number(id))).map((id) => ({ user_id: Number(id), endpoint: `x-${id}` })),
  deliver: async (devices, payload) => { sent.push({ to: devices.map((d) => d.user_id), ...payload }); return true; },
};
after(() => {
  suite.push = push;
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const person = (username, name) => {
  const user = createUser({ username, display_name: name });
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ lang: 'en' }), user.id);
  return user;
};
const ana = person('ana', 'Ana');
const bob = person('bob', 'Bob');
const cleo = person('cleo', 'Cleo');
const project = (name, icon) => {
  const p = store.createProject(ana.id, { name, color: '#0e7c86', icon });
  for (const user of [bob, cleo]) {
    store.offerMember(p.id, ana.id, user.id, 'member');
    store.acceptOffer(p.id, user.id);
  }
  return p;
};
const site = project('Site', '🏗️');
const shop = project('Shop', '🛒');
const task = (p, title, assignee = null, by = ana) => store.createTask(p.id, by.id, { title, ...(assignee ? { assignee_id: assignee.id } : {}) });

const settled = () => new Promise((resolve) => setImmediate(resolve));
/** What went since the last look, and nothing left waiting for the next test. */
async function take() {
  await settled();
  const out = sent.splice(0);
  await notices.flushNotices();
  sent.length = 0;
  return out;
}
await take();   // the offers' own notices

test('assigned: 25 s from the last task given, then one notice with all of them', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = task(site, 'Order the scaffolding', bob);
  t.mock.timers.tick(20_000);
  task(site, 'Measure', bob);
  t.mock.timers.tick(24_999);
  await settled();
  assert.deepEqual(sent, [], 'not before 25 s without another');
  t.mock.timers.tick(1);
  const out = await take();
  assert.deepEqual(out, [{
    to: [bob.id], title: '🏗️ Site', body: 'Ana assigned you “Order the scaffolding” and “Measure”',
    tag: `assigned-${site.id}`, url: `/?project=${site.id}`,
  }]);
  assert.ok(first.id);
});

test('one notice per kind, person, project and whoever made the change; a single task leads to it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const forBob = task(site, 'Plaster', bob);
  const forCleo = task(site, 'Paint', cleo);
  const elsewhere = task(shop, 'Shelves', bob);
  const byBob = task(site, 'Tiles', cleo, bob);
  t.mock.timers.tick(25_000);
  const out = await take();
  const sorted = out.map((n) => [n.to[0], n.body, n.url]).sort((a, b) => a[2].localeCompare(b[2]) || a[0] - b[0] || a[1].localeCompare(b[1]));
  assert.deepEqual(sorted, [
    [bob.id, 'Ana assigned you “Plaster”', `/?project=${site.id}&task=${forBob.id}`],
    [cleo.id, 'Ana assigned you “Paint”', `/?project=${site.id}&task=${forCleo.id}`],
    [cleo.id, 'Bob assigned you “Tiles”', `/?project=${site.id}&task=${byBob.id}`],
    [bob.id, 'Ana assigned you “Shelves”', `/?project=${shop.id}&task=${elsewhere.id}`],
  ].sort((a, b) => a[2].localeCompare(b[2]) || a[0] - b[0] || a[1].localeCompare(b[1])));
});

test('only what is still true when it goes: a task given on to someone else, or finished, says nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const moved = task(site, 'Moved on', bob);
  const kept = task(site, 'Kept', bob);
  const finished = task(site, 'Finished at once', bob);
  store.updateTask(moved.id, ana.id, { assignee_id: cleo.id });
  store.updateTask(finished.id, ana.id, { status: 'done' });
  store.updateTask(kept.id, ana.id, { title: 'Kept, renamed' });
  t.mock.timers.tick(25_000);
  const out = await take();
  const of = (id) => out.find((n) => n.to[0] === id);
  assert.equal(out.length, 2, JSON.stringify(out));
  assert.equal(of(bob.id)?.body, 'Ana assigned you “Kept”', 'the title it had when given');
  assert.equal(of(cleo.id)?.body, 'Ana assigned you “Moved on”');
});

test('unblocked: what waited only for a finished task can start, told to whoever has it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const before = task(site, 'Dig');
  const after1 = task(site, 'Pour', bob);
  const after2 = task(site, 'Level', bob);
  await take();
  for (const successor of [after1, after2]) {
    store.createDependency(site.id, { predecessor_id: before.id, successor_id: successor.id, type: 'FS' });
  }
  store.updateTask(before.id, ana.id, { status: 'done' });
  t.mock.timers.tick(25_000);
  const out = await take();
  assert.deepEqual(out.map((n) => [n.to, n.body, n.tag]), [[[bob.id], 'Ana finished “Dig”: you can start “Pour” and “Level”', `unblocked-${site.id}`]]);
});

test('never to whoever made it, nor to who turned it off or has no device', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  task(site, 'Mine', ana);
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ lang: 'en', notices: { assigned: false } }), cleo.id);
  task(site, 'Off', cleo);
  withoutDevice.add(bob.id);
  task(site, 'Nowhere', bob);
  withoutDevice.delete(bob.id);
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ lang: 'en' }), cleo.id);
  t.mock.timers.tick(25_000);
  assert.deepEqual(await take(), []);
});

test('flushNotices sends what waits at once, and its wait is over', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  task(site, 'Now', bob);
  task(shop, 'Now too', cleo);
  await notices.flushNotices();
  assert.deepEqual(sent.map((n) => n.to[0]).sort(), [bob.id, cleo.id].sort());
  t.mock.timers.tick(25_000);
  await settled();
  assert.equal(sent.length, 2, 'not a second time');
  await take();
});

test('a group that fails to go is logged, and throws nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  const logged = mock.method(console, 'error', () => {});
  t.after(() => logged.mock.restore());
  const deliver = suite.push.deliver;
  suite.push.deliver = () => Promise.reject(new Error('push down'));
  t.after(() => { suite.push.deliver = deliver; });
  task(site, 'Lost', bob);
  t.mock.timers.tick(25_000);
  await settled();
  await settled();
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [['[notices] push down']]);
  assert.deepEqual(unhandled, []);
  suite.push.deliver = deliver;
  await notices.flushNotices();
  assert.deepEqual(sent, [], 'and it is gone');
});
