/**
 * What Projects gives Cronum Work's daily summary (createModule().day, day.js): in the morning,
 * someone's open tasks of their active projects that are overdue or take in today, the days the
 * chart draws; in the evening, the tasks they finished on their day, read in their zone. And,
 * where the host sends that summary (`suite.daySummary`), Projects' own of deadlines doesn't go.
 * Against a temporary database of this process, deleted at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-day-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';
process.env.DIGEST_HOUR = '8';

const { suite } = await import('../server/platform.js');
const { run, get, tx, createUser } = await import('../server/db.js');
const { createModule } = await import('../server/module.js');
const { DAY_LIMIT } = await import('../server/day.js');
const store = await import('../server/store.js');
const notices = await import('../server/notices.js');
const { serializeUser } = await import('../server/api.js');
const { dayIn, inZoneOf } = await import('../server/suite/time.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

/** A module's part as the host asks it: each call in the zone of the person it is for (suite-core day.js, calendar.js). */
const asTheHostAsks = (part) => Object.fromEntries(Object.entries(part)
  .map(([name, ask]) => [name, (user, args) => inZoneOf(user, () => ask(user, args))]));
const day = asTheHostAsks(createModule().day);
const TODAY = '2026-11-04';

/* ------------------------------ the install ------------------------------ */

const person = (username, tz = null) => {
  const { id } = createUser({ username, display_name: username });
  if (tz) run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ tz, language: 'en' }), id);
  return get('SELECT * FROM users WHERE id = ?', id);
};
const me = person('day1', 'Europe/Madrid');
const teammate = person('day2', 'Europe/Madrid');
const stranger = person('day3');
const planner = person('day4');

let order = 0;
function project(owner, name, { status = 'active', members = [], offers = [] } = {}) {
  const { lastInsertRowid: id } = run(
    `INSERT INTO projects_projects (owner_id, name, color, icon, status, sort_order, settings)
     VALUES (?, ?, '#0e7c86', '📁', ?, ?, '{}')`, owner.id, name, status, order++,
  );
  run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', id, owner.id, 'owner');
  for (const u of members) run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', id, u.id, 'member');
  for (const u of offers) run('INSERT INTO projects_offers (project_id, user_id, role) VALUES (?, ?, ?)', id, u.id, 'member');
  return Number(id);
}

function task(projectId, title, {
  parent = null, start = null, end = null, days = null, status = 'todo', assignee = null, milestone = false,
  completedAt = null, by = null,
} = {}) {
  return Number(run(
    `INSERT INTO projects_tasks (project_id, parent_id, title, status, start_date, end_date, duration_days,
                                 assignee_id, is_milestone, sort_order, completed_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    projectId, parent, title, status, start, end, days, assignee?.id ?? null, milestone ? 1 : 0, order++,
    completedAt, by?.id ?? null,
  ).lastInsertRowid);
}

const ids = tx(() => {
  const launch = project(me, 'Launch', { members: [teammate] });
  const phase = task(launch, 'Design', { assignee: me });
  const sketch = task(launch, 'Sketch', { parent: phase, start: '2026-11-02', end: '2026-11-06', assignee: me });
  task(launch, 'Polish', { parent: phase, start: '2026-11-05', end: '2026-11-07', assignee: me });
  const late = task(launch, 'Late report', { start: '2026-10-01', end: '2026-10-05' });
  task(launch, 'For the teammate', { end: '2026-11-01', assignee: teammate });
  // Only a duration and nothing before it: it floats on today.
  const floating = task(launch, 'Floating', { days: 3, assignee: me });
  const milestone = task(launch, 'Milestone today', { end: TODAY, milestone: true, assignee: me });
  const ancient = task(launch, 'From last year', { start: '2025-03-01', end: '2025-03-02' });
  task(launch, 'Done late', { end: '2026-11-01', status: 'done', assignee: me });
  task(launch, 'Undated', { assignee: me });

  const paused = project(me, 'Paused', { status: 'paused' });
  task(paused, 'Paused task', { end: '2026-11-01' });
  const theirs = project(planner, 'Theirs', { members: [me] });
  const forMe = task(theirs, 'For me there', { end: '2026-11-03', assignee: me });
  task(theirs, 'Nobody there', { end: '2026-11-03' });
  const secret = project(stranger, 'Secret', { offers: [me] });
  task(secret, 'Secret', { end: '2026-11-03', assignee: me });
  return { launch, phase, sketch, late, floating, milestone, ancient, theirs, forMe, secret };
});

const titles = (items) => items.map((item) => item.title);
const find = (items, id) => items.find((item) => item.id === id);

/* --------------------------------- agenda -------------------------------- */

test('The morning: what is overdue, however old, dated by its end, and what takes in today', async () => {
  const items = await day.agenda(me, { today: TODAY });
  assert.deepEqual(find(items, ids.sketch), {
    type: 'task', id: ids.sketch, title: 'Sketch', date: TODAY, where: 'Launch › Design',
    url: `?project=${ids.launch}&task=${ids.sketch}`, mine: true,
  });
  assert.equal(find(items, ids.late).date, '2026-10-05');
  assert.equal(find(items, ids.ancient).date, '2025-03-02');
  assert.equal(find(items, ids.milestone).type, 'milestone');
  assert.equal(find(items, ids.milestone).date, TODAY);
  assert.equal(find(items, ids.floating).date, TODAY, 'floating on today');
  assert.equal(find(items, ids.forMe).where, 'Theirs');
  assert.ok(!titles(items).includes('Polish'), 'not what starts tomorrow');
  assert.ok(!titles(items).includes('Design'), 'a phase is its parts');
  assert.ok(!titles(items).includes('Done late') && !titles(items).includes('Undated'));
  assert.ok(items.every((item) => item.date <= TODAY));
  const dates = items.map((item) => item.date);
  assert.deepEqual(dates, [...dates].sort(), 'the oldest first');
});

test('Theirs as the calendar counts it: assigned to them, or to nobody where they may edit', async () => {
  const items = await day.agenda(me, { today: TODAY });
  assert.ok(find(items, ids.late), "nobody's in their own project");
  assert.ok(!titles(items).includes('For the teammate'));
  // A member of someone else's project has its unassigned tasks too, as on the calendar.
  assert.ok(titles(items).includes('Nobody there'), "nobody's where they edit is theirs too");
  const team = await day.agenda(teammate, { today: TODAY });
  assert.deepEqual(titles(team), ['From last year', 'Late report', 'For the teammate']);
  const owner = await day.agenda(planner, { today: TODAY });
  assert.deepEqual(titles(owner), ['Nobody there']);
});

test('…and whoever only reads a project has none of its unassigned tasks, on the calendar either', async () => {
  const reader = person('day-reader');
  run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', ids.launch, reader.id, 'viewer');
  const forReader = task(ids.launch, 'For the reader', { end: '2026-11-02', assignee: reader });
  assert.deepEqual(titles(await day.agenda(reader, { today: TODAY })), ['For the reader']);
  const calendar = asTheHostAsks(createModule().calendar);
  const mine = (user) => calendar.range(user, { from: '2025-01-01', to: '2026-12-31' })
    .filter((item) => item.mine && item.type !== 'project').map((item) => item.title).sort();
  assert.deepEqual(mine(reader), ['For the reader'], 'the calendar’s «Only mine» is the same');
  // The same tasks in both, for a member too.
  const sameFor = (user) => assert.deepEqual(
    titles(day.agenda(user, { today: TODAY })).every((title) => mine(user).includes(title)), true, user.username);
  for (const user of [me, teammate, planner]) sameFor(user);
  run('DELETE FROM projects_tasks WHERE id = ?', forReader);
  run('DELETE FROM project_members WHERE user_id = ?', reader.id);
});

test('Only active projects they take part in: not paused, not only offered', async () => {
  const items = await day.agenda(me, { today: TODAY });
  assert.ok(!titles(items).includes('Paused task'));
  assert.ok(!titles(items).includes('Secret'));
  assert.deepEqual(await day.agenda(stranger, { today: TODAY }), [], 'assigned to me, not to its owner');
});

test(`At most ${DAY_LIMIT}, the oldest kept; nothing there is nothing`, async () => {
  const busy = person('day-busy');
  const pile = project(busy, 'Pile');
  tx(() => {
    for (let n = 0; n < DAY_LIMIT + 5; n++) task(pile, `Overdue ${n}`, { end: n < 5 ? '2026-01-01' : '2026-10-01' });
  });
  const items = await day.agenda(busy, { today: TODAY });
  assert.equal(items.length, DAY_LIMIT);
  assert.ok(items.slice(0, 5).every((item) => item.date === '2026-01-01'));
  assert.deepEqual(await day.agenda(person('day-nobody'), { today: TODAY }), []);
  assert.deepEqual(await day.agenda(me, { today: 'today' }), []);
  assert.deepEqual(await day.agenda(me, {}), []);
});

test('Behind more overdue than the cap, all of today’s are there, and the host is told how many are overdue', async () => {
  // Before: the 200 oldest of everything, and today's, the newest, never made it.
  const busy = person('day-busier');
  const pile = project(busy, 'Big pile');
  tx(() => {
    for (let n = 0; n < DAY_LIMIT + 30; n++) task(pile, `Late ${n}`, { end: '2026-09-01' });
    for (let n = 0; n < 3; n++) task(pile, `Today ${n}`, { start: TODAY, end: TODAY });
  });
  const items = await day.agenda(busy, { today: TODAY });
  assert.ok(Array.isArray(items), 'a host that doesn’t ask with limit gets the list, as before');
  assert.equal(items.filter((item) => item.date < TODAY).length, DAY_LIMIT);
  assert.deepEqual(items.filter((item) => item.date === TODAY).map((item) => item.title), ['Today 0', 'Today 1', 'Today 2']);
  const asked = await day.agenda(busy, { today: TODAY, limit: 50 });
  assert.equal(asked.overdueTotal, DAY_LIMIT + 30, 'the real total');
  assert.equal(asked.items.filter((item) => item.date < TODAY).length, 50, 'the oldest of the host’s limit');
  assert.equal(asked.items.filter((item) => item.date === TODAY).length, 3);
  // The host's limit holds for each of the two apart (suite-core 0.280.0).
  const tight = await day.agenda(busy, { today: TODAY, limit: 2 });
  assert.deepEqual(tight.items.map((item) => item.date), ['2026-09-01', '2026-09-01', TODAY, TODAY]);
  assert.equal(tight.overdueTotal, DAY_LIMIT + 30);
});

/* ---------------------------------- done --------------------------------- */

test('The evening: what they finished on their day, in their zone, not by the date of the stamp', async () => {
  // Madrid is UTC+1 in November: its 4th runs from 23:00 UTC on the 3rd to 23:00 UTC on the 4th.
  const did = tx(() => {
    const phase = task(ids.launch, 'Build', { status: 'done', completedAt: '2026-11-04 10:00:00', by: me });
    return {
      phase,
      part: task(ids.launch, 'Build part', { parent: phase, status: 'done', completedAt: '2026-11-04 10:00:00', by: me }),
      midnight: task(ids.launch, 'Just after midnight', { status: 'done', completedAt: '2026-11-03 23:30:00', by: me }),
      evening: task(ids.launch, 'Late evening', { status: 'done', completedAt: '2026-11-04 22:30:00', by: me, milestone: true }),
      there: task(ids.theirs, 'Done there', { status: 'done', completedAt: '2026-11-04 12:00:00', by: me }),
      before: task(ids.launch, 'Before midnight', { status: 'done', completedAt: '2026-11-03 22:30:00', by: me }),
      after: task(ids.launch, 'Past midnight here', { status: 'done', completedAt: '2026-11-04 23:30:00', by: me }),
      teammate: task(ids.launch, 'Mine, finished by the teammate', {
        status: 'done', completedAt: '2026-11-04 12:00:00', by: teammate, assignee: me,
      }),
      secret: task(ids.secret, 'Done where I am not', { status: 'done', completedAt: '2026-11-04 12:00:00', by: me }),
      reopened: task(ids.launch, 'Reopened', { status: 'doing', completedAt: '2026-11-04 12:00:00', by: me }),
    };
  });
  const items = await day.done(me, { day: TODAY });
  assert.deepEqual(items.map((item) => item.id), [did.evening, did.there, did.part, did.midnight], 'the latest first');
  assert.deepEqual((await day.done(me, { day: TODAY, limit: 2 })).map((item) => item.id), [did.evening, did.there], 'the host’s limit, the latest kept');
  assert.deepEqual(find(items, did.evening), {
    type: 'milestone', id: did.evening, title: 'Late evening', at: '2026-11-04T22:30:00.000Z', where: 'Launch',
    url: `?project=${ids.launch}&task=${did.evening}`, kind: 'completed',
  });
  assert.equal(find(items, did.part).where, 'Launch › Build');
  assert.deepEqual(titles(await day.done(teammate, { day: TODAY })), ['Mine, finished by the teammate'],
    'who finished it, not whose it was');
  assert.deepEqual(await day.done(me, { day: '2026-10-01' }), []);
  assert.deepEqual(await day.done(me, { day: 'yesterday' }), []);
  assert.deepEqual(await day.done(person('day-idle'), { day: TODAY }), []);
});

test('Far ahead of UTC, the day starts on the day before in UTC', async () => {
  const far = person('day-far', 'Pacific/Auckland');
  const own = project(far, 'Far');
  // Auckland is UTC+13 in November: noon UTC on the 3rd is one in the morning of the 4th there.
  const early = task(own, 'Early there', { status: 'done', completedAt: '2026-11-03 12:00:00', by: far });
  assert.deepEqual((await day.done(far, { day: TODAY })).map((item) => item.id), [early]);
});

test('Finishing a task is what counts: then, by whom; again, the same time; reopened, none', async () => {
  const own = store.createProject(me.id, { name: 'Real', color: '#0e7c86', icon: 'R' });
  const created = store.createTask(own.id, me.id, { title: 'To finish' });
  store.updateTask(created.id, me.id, { status: 'done' });
  const stamp = get('SELECT completed_at FROM projects_tasks WHERE id = ?', created.id).completed_at;
  const today = dayIn('Europe/Madrid', new Date());
  assert.ok((await day.done(me, { day: today })).some((item) => item.id === created.id), 'finished today, here');

  run('UPDATE projects_tasks SET completed_at = ? WHERE id = ?', '2026-11-01 09:00:00', created.id);
  store.updateTask(created.id, me.id, { status: 'done', title: 'To finish, renamed' });
  assert.equal(get('SELECT completed_at FROM projects_tasks WHERE id = ?', created.id).completed_at, '2026-11-01 09:00:00',
    'sent as done again, it keeps when it became done');
  store.updateTask(created.id, me.id, { status: 'doing' });
  assert.equal(get('SELECT completed_at FROM projects_tasks WHERE id = ?', created.id).completed_at, null);
  store.updateTask(created.id, me.id, { status: 'done' });
  assert.ok(get('SELECT completed_at FROM projects_tasks WHERE id = ?', created.id).completed_at >= stamp.slice(0, 10));

  const born = store.createTask(own.id, me.id, { title: 'Already done', status: 'done' });
  assert.ok(born.completed_at, 'born done, done now');
  assert.equal(born.completed_by, me.id, 'and by whom');
  assert.equal(store.createTask(own.id, me.id, { title: 'Still to do' }).completed_at, null);
});

/* ---------------- the summary of deadlines, in a host with its own ---------------- */

test('In a host that sends its own daily summary, Projects’ of deadlines doesn’t go; on its own it does', async () => {
  const got = [];
  const push = suite.push;
  suite.push = {
    ...push,
    subscriptionsOf: (userIds) => userIds.map((id) => ({ user_id: Number(id), endpoint: `x-${id}` })),
    deliver: async (devices, payload) => { got.push({ user: devices[0].user_id, payload }); return true; },
  };
  try {
    run("INSERT INTO notice_log (user_id, kind, day) VALUES (?, 'summary', '2026-08-01')", me.id);
    suite.daySummary = true;
    assert.equal(notices.hostSummarizes(), true);
    assert.equal(await notices.sendDailySummaries({ today: TODAY, hour: 9 }), 0);
    assert.equal(got.length, 0, 'nothing sent');
    assert.equal(get("SELECT COUNT(*) AS n FROM notice_log WHERE kind = 'summary'").n, 0,
      'nor claimed, and the log is still trimmed');
    assert.equal(serializeUser(me).day_summary, true, 'Settings says where it went');

    delete suite.daySummary;
    assert.equal(notices.hostSummarizes(), false);
    assert.equal('day_summary' in serializeUser(me), false, 'on its own the account is as it was');
    assert.ok(await notices.sendDailySummaries({ today: TODAY, hour: 9 }) >= 1);
    assert.ok(got.some((g) => g.user === me.id), 'on its own, the summary of deadlines goes as always');
  } finally {
    suite.push = push;
    delete suite.daySummary;
  }
});

test('«Done today» is whoever finished it: shifting its phase afterwards doesn’t take it from them', async () => {
  // Before: shiftTask wrote updated_by on the done parts, and the shifter got them.
  const shared = store.createProject(me.id, { name: 'Shared phase', color: '#0e7c86', icon: 'S' });
  run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', shared.id, teammate.id, 'member');
  const phase = store.createTask(shared.id, me.id, { title: 'Phase' });
  const a = store.createTask(shared.id, me.id, { title: 'Part A', parent_id: phase.id, start_date: '2026-11-10', end_date: '2026-11-11' });
  const b = store.createTask(shared.id, me.id, { title: 'Part B', parent_id: phase.id, start_date: '2026-11-12', end_date: '2026-11-13' });
  store.updateTask(a.id, me.id, { status: 'done' });
  assert.equal(get('SELECT completed_by FROM projects_tasks WHERE id = ?', a.id).completed_by, me.id);
  store.shiftTask(phase.id, teammate.id, 2);
  const after = get('SELECT start_date, updated_by, completed_by FROM projects_tasks WHERE id = ?', a.id);
  assert.deepEqual({ ...after }, { start_date: '2026-11-12', updated_by: me.id, completed_by: me.id }, 'moved, still credited to me');
  assert.equal(get('SELECT updated_by FROM projects_tasks WHERE id = ?', b.id).updated_by, teammate.id, 'an open one says who moved it');
  // Changed later by someone else, a done task stays whoever finished it.
  store.updateTask(a.id, teammate.id, { title: 'Part A, renamed' });
  const today = dayIn('Europe/Madrid', new Date());
  assert.ok((await day.done(me, { day: today })).some((item) => item.id === a.id), 'mine');
  assert.ok(!(await day.done(teammate, { day: today })).some((item) => item.id === a.id), 'not the teammate’s');
  // Reopened, nobody finished it; done again, by whoever did.
  store.updateTask(a.id, teammate.id, { status: 'doing' });
  assert.equal(get('SELECT completed_by FROM projects_tasks WHERE id = ?', a.id).completed_by, null);
  store.updateTask(a.id, teammate.id, { status: 'done' });
  assert.equal(get('SELECT completed_by FROM projects_tasks WHERE id = ?', a.id).completed_by, teammate.id);
});
