/**
 * A phase through the assistant's tools: its dates, progress and being done
 * come from its parts (store.js, deriveTasks), so update_task moves the whole block when it is
 * given a new start, as dragging it in the chart does, and says so; what can't be written on a
 * phase is refused with what to do instead, never answered «Updated» with nothing changed.
 * The tools' handlers called as the MCP calls them, against a temporary
 * database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-mcp-phase-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { get, createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const { TOOLS } = await import('../server/mcp-tools.js');
const { ResolveError } = await import('../server/resolve.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const me = createUser({ username: 'phases', display_name: 'Phases' });
const call = (name, args) => TOOLS.find((t) => t.name === name).handler(me, args).content[0].text;
const refused = (pattern) => (err) => err instanceof ResolveError && pattern.test(err.message);

const row = (id) => ({ ...get('SELECT start_date, end_date, status, progress, priority FROM projects_tasks WHERE id = ?', id) });
const dates = (id) => { const r = row(id); return `${r.start_date}..${r.end_date}`; };

const p = store.createProject(me.id, { name: 'Studio', color: '#0e7c86', icon: 'S' });
const add = (data) => store.createTask(p.id, me.id, data);
const derived = (id) => store.getProjectTasks(p.id).find((t) => t.id === id);
const design = add({ title: 'Design' });
const sketch = add({ title: 'Sketch', parent_id: design.id, start_date: '2026-11-10', end_date: '2026-11-11' });
const review = add({ title: 'Review', parent_id: design.id, start_date: '2026-11-12', end_date: '2026-11-14' });

test('a new start moves the whole phase, its parts with it, and the answer says so', () => {
  // From the 10th of November to the 1st of December: 21 days.
  const answer = call('update_task', { task: `#${design.id}`, start: '2026-12-01' });
  assert.match(answer, /^Moved "Design" 21 days later, with its parts: /);
  assert.match(answer, /Dec 1(, 2026)?–Dec 5/);
  assert.deepEqual([dates(sketch.id), dates(review.id)], ['2026-12-01..2026-12-02', '2026-12-03..2026-12-05']);
  const phase = derived(design.id);
  assert.deepEqual([phase.start_date, phase.end_date], ['2026-12-01', '2026-12-05']);
  assert.deepEqual([row(design.id).start_date, row(design.id).end_date], [null, null], 'nothing hidden on the phase\'s own row');

  // Its start and end with the same length is a move too: a week earlier.
  assert.match(call('update_task', { task: `#${design.id}`, start: '2026-11-24', end: '2026-11-28' }),
    /^Moved "Design" 7 days earlier, with its parts: /);
  assert.deepEqual([dates(sketch.id), dates(review.id)], ['2026-11-24..2026-11-25', '2026-11-26..2026-11-28']);
  assert.match(call('update_task', { task: `#${design.id}`, start: '2026-11-24' }), /^Nothing moved: "Design" already starts on Nov 24/);
});

test('what would stretch a phase, or a date of its own, is refused with what to do instead', () => {
  const before = [dates(sketch.id), dates(review.id)];
  assert.throws(() => call('update_task', { task: `#${design.id}`, start: '2026-12-01', end: '2026-12-10' }),
    refused(/is a phase: its dates come from its parts.*only a new start/));
  assert.throws(() => call('update_task', { task: `#${design.id}`, end: '2026-12-20' }),
    refused(/is a phase: its dates come from its parts.*only a new start/));
  assert.deepEqual([dates(sketch.id), dates(review.id)], before, 'nothing moved');
  assert.deepEqual([row(design.id).start_date, row(design.id).end_date], [null, null]);
});

test('a phase is not completed, reopened or given a progress by hand; its other fields change as always', () => {
  assert.throws(() => call('update_task', { task: `#${design.id}`, status: 'done' }),
    refused(/"Design" is a phase: it is complete when all of its parts are/));
  assert.throws(() => call('update_task', { task: `#${design.id}`, progress: 50 }),
    refused(/"Design" is a phase: its progress comes from its parts/));
  assert.equal(row(design.id).status, 'todo');

  // Its own status while its parts are open (waiting, as in the app's detail) and its priority are its own.
  assert.match(call('update_task', { task: `#${design.id}`, status: 'waiting', priority: 'high' }), /^Updated: /);
  assert.deepEqual([derived(design.id).status, row(design.id).priority], ['waiting', 'high']);

  // Once all its parts are done it is done, and it reopens when one of them does.
  store.updateTask(sketch.id, me.id, { status: 'done' });
  store.updateTask(review.id, me.id, { status: 'done' });
  assert.equal(derived(design.id).status, 'done');
  assert.throws(() => call('update_task', { task: `#${design.id}`, status: 'doing' }),
    refused(/"Design" is a phase: it is done because all of its parts are/));
  assert.equal(derived(design.id).status, 'done');
});

test('a part with only a duration stays where the schedule places it, and the answer names it', () => {
  const build = add({ title: 'Build' });
  const frame = add({ title: 'Frame', parent_id: build.id, start_date: '2025-03-03', end_date: '2025-03-07' });
  const loose = add({ title: 'Loose', parent_id: build.id, duration_days: 2, anchor: 'duration' });
  // The loose one floats on today, after the frame: what moves is measured from the frame,
  // 3 March 2025, so the 1st of April is 29 days later; and asking the same again moves nothing.
  const answer = call('update_task', { task: `#${build.id}`, start: '2025-04-01' });
  assert.match(answer, /^Moved "Build" 29 days later, with its parts: /);
  assert.match(answer, /\nParts with only a duration stay where the schedule places them: "Loose"\.$/);
  assert.equal(dates(frame.id), '2025-04-01..2025-04-05');
  assert.deepEqual([row(loose.id).start_date, row(loose.id).end_date], [null, null]);
  assert.match(call('update_task', { task: `#${build.id}`, start: '2025-04-01' }), /^Nothing moved: /);
  assert.equal(dates(frame.id), '2025-04-01..2025-04-05');

  // Only parts with a duration and nothing else: nothing has dates to move.
  const plan = add({ title: 'Plan' });
  add({ title: 'Step', parent_id: plan.id, duration_days: 3, anchor: 'duration' });
  assert.throws(() => call('update_task', { task: `#${plan.id}`, start: '2025-04-01' }),
    refused(/"Plan" is a phase: its dates come from its parts, and none of them has a date of its own/));
});

test('a phase whose dates are set by hand takes them as always', () => {
  const fixed = add({ title: 'Fixed' });
  add({ title: 'Inside', parent_id: fixed.id, start_date: '2027-05-03', end_date: '2027-05-04' });
  store.updateTask(fixed.id, me.id, { dates_locked: true });
  assert.match(call('update_task', { task: `#${fixed.id}`, start: '2027-05-01', end: '2027-05-20' }), /^Updated: /);
  const phase = derived(fixed.id);
  assert.deepEqual([phase.start_date, phase.end_date], ['2027-05-01', '2027-05-20']);
});

test('deleting a phase counts every part that goes with it, at every level', () => {
  const l1 = add({ title: 'L1' });
  const l2 = add({ title: 'L2', parent_id: l1.id });
  add({ title: 'L3a', parent_id: l2.id });
  add({ title: 'L3b', parent_id: l2.id });
  const alone = add({ title: 'Alone' });
  assert.equal(call('delete_task', { task: `#${l1.id}` }),
    'Moved "L1" and its 3 parts to the project\'s trash; it can be restored from there in the app.');
  assert.equal(get('SELECT COUNT(*) AS n FROM projects_tasks WHERE trash_root = ?', l1.id).n, 4, 'the phase and its three parts');
  assert.equal(call('delete_task', { task: `#${alone.id}` }),
    'Moved "Alone" to the project\'s trash; it can be restored from there in the app.');
});

test('a milestone through update_task is one day, as the app\'s switch makes it', () => {
  const span = (id) => { const r = get('SELECT is_milestone, start_date, end_date, duration_days FROM projects_tasks WHERE id = ?', id); return [r.is_milestone, r.start_date, r.end_date, r.duration_days]; };
  const fit = add({ title: 'Fit out', start_date: '2027-03-01', end_date: '2027-03-05' });
  // Switched on: its first day, both dates, nothing of the old span kept behind it.
  call('update_task', { task: `#${fit.id}`, milestone: true });
  assert.deepEqual(span(fit.id), [1, '2027-03-01', '2027-03-01', null]);
  // A new start alone moves the whole day: its end never falls before it.
  call('update_task', { task: `#${fit.id}`, start: '2027-03-20' });
  assert.deepEqual(span(fit.id), [1, '2027-03-20', '2027-03-20', null]);
  // Switched off, a task of that one day; switched off with dates given, it takes them.
  call('update_task', { task: `#${fit.id}`, milestone: false });
  assert.deepEqual(span(fit.id), [0, '2027-03-20', '2027-03-20', null]);
  call('update_task', { task: `#${fit.id}`, milestone: true, end: '2027-04-02' });
  assert.deepEqual(span(fit.id), [1, '2027-04-02', '2027-04-02', null]);
  call('update_task', { task: `#${fit.id}`, milestone: false, start: '2027-04-02', end: '2027-04-06' });
  assert.deepEqual(span(fit.id), [0, '2027-04-02', '2027-04-06', null]);
});
