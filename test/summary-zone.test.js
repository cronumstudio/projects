/**
 * The daily summary reaches each person at their morning and with their today: the zone they
 * keep (`prefs.tz`, suite-core time.js), not the server's. At 08:30 in Madrid it is still last
 * night in Los Angeles, where a summary would say "due today" of what is due tomorrow.
 * Against a temporary database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-summary-zone-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';
process.env.DIGEST_HOUR = '8';

const { suite } = await import('../server/platform.js');
const { run, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const notices = await import('../server/notices.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const zoned = (username, tz) => {
  const user = createUser({ username, display_name: username });
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ tz, language: 'en' }), user.id);
  return user;
};
const madrid = zoned('zone-madrid', 'Europe/Madrid');
const angeles = zoned('zone-angeles', 'America/Los_Angeles');

// Each with a task due on the 10th of November.
for (const user of [madrid, angeles]) {
  const p = store.createProject(user.id, { name: `Of ${user.username}`, color: '#0e7c86', icon: 'P' });
  store.createTask(p.id, user.id, { title: 'Due on the 10th', start_date: '2026-11-10', end_date: '2026-11-10' });
}

// A device for everyone, and what reaches them.
const got = [];
const push = suite.push;
suite.push = {
  ...push,
  subscriptionsOf: (ids) => ids.map((id) => ({ user_id: Number(id), endpoint: `x-${id}` })),
  deliver: async (devices, payload) => { got.push({ user: devices[0].user_id, body: payload.body }); return true; },
};
after(() => { suite.push = push; });

const sendAt = (iso) => notices.sendDailySummaries({ now: new Date(iso) });

test('at 08:30 in Madrid, Madrid has its summary and Los Angeles, at 23:30 the night before, none', async () => {
  got.length = 0;
  // 07:30 UTC: 08:30 on the 10th in Madrid, 23:30 on the 9th in Los Angeles.
  assert.equal(await sendAt('2026-11-10T07:30:00Z'), 1);
  assert.deepEqual(got.map((g) => g.user), [madrid.id]);
  assert.match(got[0].body, /today/i, 'due today, where Madrid is');
});

test('at 08:00 in Los Angeles, its summary, with its own today', async () => {
  got.length = 0;
  // 16:00 UTC: 08:00 on the 10th in Los Angeles, 17:00 in Madrid (already sent there today).
  assert.equal(await sendAt('2026-11-10T16:00:00Z'), 1);
  assert.deepEqual(got.map((g) => g.user), [angeles.id]);
  assert.match(got[0].body, /today/i, 'due today, where Los Angeles is');
});

test('once a day for each, in their day', async () => {
  got.length = 0;
  assert.equal(await sendAt('2026-11-10T18:00:00Z'), 0);
});
