/**
 * A task changed without a signal is drawn with its state worked out on the person's day, as the
 * server works it out in their zone: not on the UTC day (offline-model.js). In Madrid at half past
 * midnight UTC is still on yesterday; in Mexico City at half past six in the evening it is already
 * on tomorrow. The zone is this process's (TZ) and the clock is node:test's.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { changeTask } from '../public/js/offline-model.js';

const zoneBefore = process.env.TZ;
after(() => {
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
});

const view = (dates) => ({
  project: { id: 1 },
  tasks: [{ id: 7, parent_id: null, sort_order: 0, title: 'Tiles', status: 'todo', progress: 0, ...dates }],
  dependencies: [],
});
/** The state drawn for the task once it is renamed offline. */
const stateAfterRename = (dates) => changeTask(view(dates), 7, { title: 'Blue tiles' }).tasks[0].state;

test('in Madrid at 00:30, a task due yesterday is overdue, and one that starts today is in progress', (t) => {
  process.env.TZ = 'Europe/Madrid';
  // 23:30 UTC on 20 November: 00:30 on the 21st in Madrid.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 20, 23, 30) });
  assert.equal(stateAfterRename({ start_date: '2026-11-16', end_date: '2026-11-20' }), 'overdue');
  assert.equal(stateAfterRename({ start_date: '2026-11-21', end_date: '2026-11-25' }), 'in_progress');
});

test('in Mexico City at 18:30, a task due today is in progress, and one that starts tomorrow is upcoming', (t) => {
  process.env.TZ = 'America/Mexico_City';
  // 00:30 UTC on 21 November: 18:30 on the 20th in Mexico City.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 21, 0, 30) });
  assert.equal(stateAfterRename({ start_date: '2026-11-16', end_date: '2026-11-20' }), 'in_progress');
  assert.equal(stateAfterRename({ start_date: '2026-11-21', end_date: '2026-11-25' }), 'upcoming');
});
