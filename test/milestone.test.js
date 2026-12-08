/**
 * A milestone made in the app: the detail's
 * switch sends what offline-model.js's milestoneChange builds from the task as it is shown, and
 * through the API that leaves, switched on, a milestone of one day and, switched off, a task of
 * that one day, whatever span, anchor or links it had; drawn the same without a signal. A server of
 * its own, with a temporary DATA_DIR deleted at the end.
 *
 *   node --test test/milestone.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp, client } from '../server/suite/tools/test-kit.mjs';
import { milestoneChange, changeTask } from '../public/js/offline-model.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('The milestone switch, both ways, through the API', async (t) => {
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
    prefix: 'proyectos-milestone-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
  });
  t.after(app.stop);
  assert.equal(app.down, '', app.log);
  const admin = client(app.base, { cookieName: 'proyectos_sid' });
  assert.equal((await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' })).status, 200);
  const project = (await admin('POST', '/api/projects', { name: 'Opening', icon: '🎯' })).data;

  const P = project.id;
  const made = async (data) => (await admin('POST', `/api/projects/${P}/tasks`, data)).data;
  const read = async () => (await admin('GET', `/api/projects/${P}/tasks`)).data;
  const shown = async (id) => (await read()).tasks.find((task) => task.id === id);
  /** The switch, as the detail flips it: built from the task as the panel shows it. */
  const flip = async (id, on) => {
    const answer = await admin('PATCH', `/api/tasks/${id}`, milestoneChange(await shown(id), on));
    assert.equal(answer.status, 200, JSON.stringify(answer.data));
    return answer.data;
  };
  const span = (task) => [task.is_milestone, task.start_date, task.end_date, task.duration, task.duration_days, task.anchor];

  // A task of five days: on, the diamond on its first; off, a task of that one day, nothing kept behind.
  const fit = await made({ title: 'Fit the shop', start_date: '2027-03-01', end_date: '2027-03-05' });
  assert.deepEqual(span(await flip(fit.id, true)), [true, '2027-03-01', '2027-03-01', 1, null, 'dates']);
  assert.deepEqual(span(await flip(fit.id, false)), [false, '2027-03-01', '2027-03-01', 1, null, 'dates']);

  // One fixed by its end and a duration: the day it showed as its start, its duration gone.
  const review = await made({ title: 'Review', end_date: '2027-04-10', duration_days: 3, anchor: 'end_duration' });
  assert.equal((await shown(review.id)).start_date, '2027-04-08');
  assert.deepEqual(span(await flip(review.id, true)), [true, '2027-04-08', '2027-04-08', 1, null, 'dates']);
  // Moved later, its one day is both its dates (the panel sends it so); emptied, it has none.
  const moved = await admin('PATCH', `/api/tasks/${review.id}`, { start_date: '2027-04-20', end_date: '2027-04-20', anchor: 'dates' });
  assert.deepEqual(span(moved.data), [true, '2027-04-20', '2027-04-20', 1, null, 'dates']);
  const emptied = await admin('PATCH', `/api/tasks/${review.id}`, { start_date: null, end_date: null, anchor: 'dates' });
  assert.deepEqual(span(emptied.data).slice(0, 4), [true, null, null, null]);
  // Without a day, only the flag goes, both ways.
  assert.deepEqual(milestoneChange(emptied.data, false), { is_milestone: false });
  assert.deepEqual(span(await flip(review.id, false)).slice(0, 3), [false, null, null]);

  // With links: placed by the app after its predecessor, it stays on the day it showed; the task
  // after it, which waited for five days, waits for one; and nothing is left in conflict.
  const placed = await made({ title: 'Inspection', duration_days: 2, anchor: 'duration' });
  const after = await made({ title: 'Open the doors', start_date: '2027-03-03', end_date: '2027-03-03' });
  const link = (from, to) => admin('POST', `/api/projects/${P}/dependencies`, { predecessor_id: from, successor_id: to, type: 'FS' });
  assert.equal((await link(fit.id, placed.id)).status, 201);
  await admin('PATCH', `/api/tasks/${fit.id}`, { start_date: '2027-03-01', end_date: '2027-03-05', anchor: 'dates' });
  assert.equal((await link(fit.id, after.id)).status, 201);
  assert.equal((await shown(placed.id)).start_date, '2027-03-06', 'placed after the five days');
  assert.equal((await shown(after.id)).conflicts.length, 1, 'opening on the 3rd, before the fitting ends');

  assert.deepEqual(span(await flip(fit.id, true)).slice(0, 3), [true, '2027-03-01', '2027-03-01']);
  const view = await read();
  const now = (id) => view.tasks.find((task) => task.id === id);
  assert.equal(now(after.id).conflicts.length, 0, 'a milestone of one day: the opening on the 3rd fits');
  assert.equal(now(placed.id).start_date, '2027-03-02', 'the task the app places follows the milestone');
  assert.equal(view.project.conflict_count, 0);
  assert.deepEqual(span(await flip(placed.id, true)).slice(0, 3), [true, '2027-03-02', '2027-03-02'], 'and made a milestone, it stays on its day');
  assert.deepEqual(span(await flip(fit.id, false)).slice(0, 3), [false, '2027-03-01', '2027-03-01']);
  assert.equal((await read()).project.conflict_count, 0, 'switched off, a task of one day: still nothing in conflict');

  // A phase is no milestone: the panel offers the switch only to a task without parts.
  const phase = await made({ title: 'Works' });
  await made({ title: 'Paint', parent_id: phase.id, start_date: '2027-05-01', end_date: '2027-05-02' });
  assert.equal((await shown(phase.id)).has_children, true);
});

test('Without a signal, the switch is drawn as the server will draw it', () => {
  const view = {
    project: { id: 1 },
    tasks: [{ id: 5, parent_id: null, title: 'Fit', sort_order: 0, status: 'todo', progress: 0,
      start_date: '2027-03-01', end_date: '2027-03-05', duration: 5, is_milestone: false, anchor: 'dates' }],
    dependencies: [],
  };
  const on = changeTask(view, 5, milestoneChange(view.tasks[0], true)).tasks[0];
  assert.deepEqual([on.is_milestone, on.start_date, on.end_date, on.duration, on.anchor, on.pending], [true, '2027-03-01', '2027-03-01', 1, 'dates', true]);
  const off = changeTask({ ...view, tasks: [on] }, 5, milestoneChange(on, false)).tasks[0];
  assert.deepEqual([off.is_milestone, off.start_date, off.end_date, off.duration], [false, '2027-03-01', '2027-03-01', 1]);
  // Its end only (a due date): that day.
  assert.deepEqual(milestoneChange({ start_date: null, end_date: '2027-06-30' }, true),
    { is_milestone: true, start_date: '2027-06-30', end_date: '2027-06-30', anchor: 'dates' });
});
