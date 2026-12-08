/**
 * What Projects puts on Cronum Work's calendar (createModule().calendar, calendar.js): the
 * days the chart draws —an end from a start and a duration, a duration placed after its
 * predecessor, a phase wrapping its parts— for the projects someone takes part in, and only
 * what overlaps the days asked.
 * Against a temporary database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-calendar-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';

const { suite } = await import('../server/platform.js');
const { run, tx, createUser } = await import('../server/db.js');
const { createModule } = await import('../server/module.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const { calendar } = createModule();

/* ------------------------------ the install ------------------------------ */

const me = createUser({ username: 'calendar1', display_name: 'Me' });
const teammate = createUser({ username: 'calendar2', display_name: 'Teammate' });
const stranger = createUser({ username: 'calendar3', display_name: 'Stranger' });
const invited = createUser({ username: 'calendar4', display_name: 'Invited' });
const planner = createUser({ username: 'calendar5', display_name: 'Planner' });

let order = 0;
function project(owner, name, { status = 'active', start = null, end = null, members = [], offers = [] } = {}) {
  const { lastInsertRowid: id } = run(
    `INSERT INTO projects_projects (owner_id, name, color, icon, status, start_date, end_date, sort_order, settings)
     VALUES (?, ?, '#0e7c86', '📁', ?, ?, ?, ?, '{}')`, owner.id, name, status, start, end, order++,
  );
  run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', id, owner.id, 'owner');
  for (const u of members) run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', id, u.id, 'member');
  for (const u of offers) run('INSERT INTO projects_offers (project_id, user_id, role) VALUES (?, ?, ?)', id, u.id, 'member');
  return id;
}

function task(projectId, title, {
  parent = null, start = null, end = null, days = null, status = 'todo', assignee = null, milestone = false,
} = {}) {
  return run(
    `INSERT INTO projects_tasks (project_id, parent_id, title, status, start_date, end_date, duration_days,
                                 assignee_id, is_milestone, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    projectId, parent, title, status, start, end, days, assignee?.id ?? null, milestone ? 1 : 0, order++,
  ).lastInsertRowid;
}

const ids = tx(() => {
  const launch = project(me, 'Launch', { members: [teammate] });
  const phase = task(launch, 'Design');
  // Stored: a start and a duration. Its end is deduced.
  const sketch = task(launch, 'Sketch', { parent: phase, start: '2026-11-02', days: 3, assignee: me });
  // Stored: only a duration. It goes right after its predecessor.
  const review = task(launch, 'Review', { parent: phase, days: 2, status: 'done', assignee: teammate });
  run('INSERT INTO dependencies (project_id, predecessor_id, successor_id) VALUES (?, ?, ?)', launch, sketch, review);
  const demo = task(launch, 'Demo', { end: '2026-11-10', milestone: true, assignee: me });
  const ship = task(launch, 'Ship', { start: '2026-12-01', end: '2026-12-05' });
  task(launch, 'Someday');

  const shelved = project(me, 'Shelved', { status: 'archived' });
  task(shelved, 'Old work', { start: '2026-11-03', end: '2026-11-03' });
  const deadline = project(me, 'Deadline', { end: '2026-11-20' });
  const window = project(planner, 'Window', { start: '2026-11-01', end: '2026-11-25' });
  const inside = task(window, 'Inside', { start: '2026-11-03', end: '2026-11-04' });
  task(window, 'Late', { start: '2026-11-24', end: '2026-11-27' });
  const theirs = project(stranger, 'Theirs', { offers: [invited] });
  const secret = task(theirs, 'Secret', { start: '2026-11-03', end: '2026-11-04', assignee: stranger });
  return { launch, phase, sketch, review, demo, ship, shelved, deadline, window, inside, theirs, secret };
});

const NOVEMBER = { from: '2026-11-01', to: '2026-11-30' };
const find = (items, type, id) => items.find((item) => item.type === type && item.id === id);

/* -------------------------------- the tests ------------------------------ */

test('A start and a duration end where the chart ends them', () => {
  const items = calendar.range(me, NOVEMBER);
  assert.deepEqual(find(items, 'task', ids.sketch), {
    type: 'task', id: ids.sketch, title: 'Sketch', start: '2026-11-02', end: '2026-11-04',
    state: 'open', where: 'Launch › Design', url: `?project=${ids.launch}&task=${ids.sketch}`, mine: true,
  });
});

test('A duration alone goes after its predecessor, and the phase wraps its parts', () => {
  const items = calendar.range(me, NOVEMBER);
  const review = find(items, 'task', ids.review);
  assert.equal(review.start, '2026-11-05');
  assert.equal(review.end, '2026-11-06');
  assert.equal(review.state, 'done');
  assert.equal(review.mine, false, 'assigned to someone else');
  const phase = find(items, 'phase', ids.phase);
  assert.deepEqual([phase.start, phase.end, phase.state, phase.where], ['2026-11-02', '2026-11-06', 'open', 'Launch']);
  const demo = find(items, 'milestone', ids.demo);
  assert.deepEqual([demo.start, demo.end, demo.where, demo.mine], ['2026-11-10', '2026-11-10', 'Launch', true]);
  // The project takes the time its tasks take, and its own dates where they reach further.
  const launch = find(items, 'project', ids.launch);
  assert.deepEqual([launch.start, launch.end, launch.url, launch.mine], ['2026-11-02', '2026-12-05', `?project=${ids.launch}`, true]);
  const deadline = find(items, 'project', ids.deadline);
  assert.deepEqual([deadline.start, deadline.end], ['2026-11-20', '2026-11-20']);
  const planned = calendar.range(planner, NOVEMBER);
  const window = find(planned, 'project', ids.window);
  assert.deepEqual([window.start, window.end], ['2026-11-01', '2026-11-27'], "its own start, its late task's end");
  assert.equal(find(planned, 'task', ids.inside).mine, true, 'nobody assigned');
  assert.ok(!items.some((item) => item.title === 'Someday'), 'what has no date is left out');
  const starts = items.map((item) => item.start);
  assert.deepEqual(starts, [...starts].sort(), 'the earliest first');
});

test('Only the projects someone takes part in, archived ones left out', () => {
  const mine = calendar.range(me, NOVEMBER);
  assert.ok(!mine.some((item) => item.title === 'Shelved' || item.title === 'Old work'), 'archived');
  assert.ok(!find(mine, 'task', ids.secret) && !find(mine, 'project', ids.theirs), 'not a member');

  const team = calendar.range(teammate, NOVEMBER);
  assert.equal(find(team, 'task', ids.sketch).mine, false);
  assert.equal(find(team, 'task', ids.review).mine, true);
  assert.equal(find(team, 'phase', ids.phase).mine, true, "nobody assigned: anyone's");
  assert.equal(find(team, 'project', ids.launch).mine, false, 'not its owner');
  assert.ok(!find(team, 'project', ids.deadline), 'only its owner is in it');

  assert.deepEqual(calendar.range(stranger, NOVEMBER).map((item) => [item.type, item.id]),
    [['project', ids.theirs], ['task', ids.secret]]);
  assert.deepEqual(calendar.range(invited, NOVEMBER), [], 'an offer not answered is not a place');
});

test('Whatever overlaps the days asked, both ends included', () => {
  const on = (from, to = from) => calendar.range(me, { from, to }).map((item) => `${item.type} ${item.title}`).sort();
  assert.deepEqual(on('2026-11-04'), ['phase Design', 'project Launch', 'task Sketch']);
  assert.deepEqual(on('2026-11-05'), ['phase Design', 'project Launch', 'task Review']);
  assert.deepEqual(on('2026-11-07', '2026-11-09'), ['project Launch']);
  assert.deepEqual(on('2026-11-10'), ['milestone Demo', 'project Launch']);
  assert.deepEqual(on('2026-10-01', '2026-11-02'), ['phase Design', 'project Launch', 'task Sketch']);
  assert.deepEqual(on('2026-12-05', '2027-01-31'), ['project Launch', 'task Ship']);
  assert.deepEqual(on('2026-12-06', '2027-01-31'), []);
  assert.deepEqual(on('2026-11-30', '2026-11-01'), [], 'an end before the start');
  assert.deepEqual(on('2026-11-31'), [], 'not a day');
});
