/**
 * The day where the person is, in the two places that still read it elsewhere: the burndown
 * counts a task done on the day it was done in their zone, not
 * on its day in UTC; and a task's card for Cronum Work's links shows the dates the chart
 * draws in their zone, as the calendar does. The server's zone is set far from the person's
 * (Pago Pago, UTC−11, and Kiritimati, UTC+14: their dates always differ), against a temporary
 * database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-zones-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';
process.env.TZ = 'Pacific/Pago_Pago';

const { suite } = await import('../server/platform.js');
const { run, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const { projectStats } = await import('../server/stats.js');
const { createModule } = await import('../server/module.js');
const { inZoneOf, todayIn } = await import('../server/suite/time.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

test('the burndown counts a task done on the day it was done where the person is', () => {
  const leaf = (id, status, completedAt) => ({
    id, depth: 0, has_children: false, status, progress: status === 'done' ? 100 : 0, duration: 5,
    start_date: '2025-03-03', end_date: '2025-03-07', completed_at: completedAt, state: status === 'done' ? 'done' : 'overdue',
  });
  // Done at 01:00 and at 23:30 UTC of the 6th and the 5th of March 2025.
  const tasks = [leaf(1, 'done', '2025-03-06 01:00:00'), leaf(2, 'done', '2025-03-05 23:30:00'), leaf(3, 'todo', null)];
  const left = (tz, date) => inZoneOf({ prefs: { tz } }, () => projectStats(tasks, { start_date: null, end_date: null }))
    .burndown.points.find((p) => p.date === date).remaining;
  // In New York (UTC−5 then) both were done on the evening of the 5th: at 20:00 and 18:30.
  assert.deepEqual([left('America/New_York', '2025-03-04'), left('America/New_York', '2025-03-05')], [3, 1]);
  // In Madrid (UTC+1) both on the 6th, at 02:00 and at 00:30: nothing went on the 5th.
  assert.deepEqual([left('Europe/Madrid', '2025-03-05'), left('Europe/Madrid', '2025-03-06')], [3, 1]);
});

test('a task\'s card shows its dates as the person\'s today places it', () => {
  const kiritimati = createUser({ username: 'zones-kiritimati', display_name: 'Kiritimati' });
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ tz: 'Pacific/Kiritimati' }), kiritimati.id);
  const person = store.visiblePeople(kiritimati.id).find((u) => u.id === kiritimati.id);
  const p = store.createProject(kiritimati.id, { name: 'Far', color: '#0e7c86', icon: 'F' });
  // One day long, with nothing before it: it floats on today, and is due today.
  const floating = store.createTask(p.id, kiritimati.id, { title: 'Floating', duration_days: 1, anchor: 'duration' });
  const { cards } = createModule();
  const theirs = todayIn('Pacific/Kiritimati');
  assert.notEqual(theirs, todayIn('Pacific/Pago_Pago'), 'the two zones are on different days');
  assert.equal(cards.task.read(person, String(floating.id)).due, theirs);
  assert.equal(cards.task.readMany(person, [String(floating.id)]).get(String(floating.id)).due, theirs);
  assert.equal(cards.task.search(person, 'Floating')[0].due, theirs);
});
