/**
 * Projects' part of Cronum Work's examples (createModule().sampleData, server/sample-data.js), called
 * as the host calls it (suite-core sample-data.js): each seed and each removal in a transaction of
 * its own, in the person's zone. Each story's plan comes out as told —its phases, tasks, milestone
 * and links, dated around the person's today, with no conflict and the today line inside the work
 * under way— in each language from its catalog; taking it away deletes all of it, whatever the
 * person changed or added inside, and nothing of theirs outside it. Against a temporary database of
 * this process, with the suite's plans on (a Free account at its cap still gets it), deleted at the
 * end.
 *
 *   npm test
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-sample-'));
process.env.DATA_DIR = DATA_DIR;
process.env.HOT_RELOAD = 'false';
process.env.PLANS = 'cronum-work';

const { suite } = await import('../server/platform.js');
const { run, get, all, createUser } = await import('../server/db.js');
const { createModule } = await import('../server/module.js');
const store = await import('../server/store.js');
const { computeSchedule } = await import('../server/schedule.js');
const { cards } = await import('../server/cards.js');
const { buildModel } = await import('../public/js/gantt-model.js');
const { inZoneOf, todayFor, addDays, dayIn, isoInstant, zoneOf } = await import('../server/suite/time.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const { sampleData } = createModule();
const LANGS = ['en', 'es', 'fr', 'de', 'it'];
const CATALOGS = Object.fromEntries(LANGS.map((lang) => [lang,
  JSON.parse(readFileSync(path.join(ROOT, 'public', 'i18n', `${lang}.json`), 'utf8'))]));

/**
 * The stories as they are told, written here on their own: [phase, [[task, from, to, status,
 * progress]…]] in days from today, the milestone [key, day], each link [predecessor, successor]
 * finish to start, the anchors, each phase's span, and some of the slack the schedule gives.
 */
const C = (name) => `sample.cafe.${name}`;
const A = (name) => `sample.app.${name}`;
const STORIES = {
  cafe: {
    name: C('project'), description: C('projectDescription'), icon: '☕', color: '#8a6a45', start: -14,
    phases: [
      [C('phase.works'), [
        [C('task.lease'), -14, -13, 'done', 100],
        [C('task.plans'), -12, -6, 'done', 100],
        [C('task.electrical'), -3, 5, 'doing', 40],
        [C('task.paint'), 6, 13, 'todo', 0],
        [C('task.furniture'), 14, 19, 'todo', 0],
      ]],
      [C('phase.permits'), [
        [C('task.licence'), -10, 3, 'doing', 70],
        [C('task.health'), 4, 10, 'todo', 0],
      ]],
      [C('phase.menu'), [
        [C('task.coffee'), -7, 3, 'doing', 60],
        [C('task.menu'), 4, 10, 'todo', 0],
        [C('task.recipes'), 11, 22, 'todo', 0],
      ]],
      [C('phase.brand'), [
        [C('task.logo'), -5, 2, 'doing', 80],
        [C('task.sign'), 3, 14, 'todo', 0],
        [C('task.countdown'), 15, 33, 'todo', 0],
      ]],
    ],
    milestone: [C('task.opening'), 35],
    links: [
      [C('task.electrical'), C('task.paint')], [C('task.paint'), C('task.furniture')],
      [C('task.licence'), C('task.health')], [C('task.coffee'), C('task.menu')], [C('task.menu'), C('task.recipes')],
      [C('task.logo'), C('task.sign')], [C('task.logo'), C('task.countdown')],
      [C('task.furniture'), C('task.opening')], [C('task.health'), C('task.opening')],
      [C('task.recipes'), C('task.opening')], [C('task.sign'), C('task.opening')],
    ],
    anchors: {
      works: C('phase.works'), electricity: C('task.electrical'), coffee: C('task.coffee'), menu: C('task.menu'),
      sign: C('task.sign'), social: C('task.countdown'), opening: C('task.opening'),
    },
    spans: [[-14, 19], [-10, 10], [-7, 22], [-5, 33]],
    slack: { [C('task.countdown')]: 2, [C('task.recipes')]: 12, [C('task.furniture')]: 15 },
    // To use it as a plan is used, in the removal's test.
    drag: C('task.electrical'), stretch: C('task.paint'), finish: C('task.logo'), trash: C('task.countdown'),
    rename: C('task.menu'), annotate: C('phase.permits'), file: C('task.plans'), move: C('task.health'),
  },
  app: {
    name: A('project'), description: A('projectDescription'), icon: '📱', color: '#2564cf', start: -14,
    phases: [
      [A('phase.design'), [
        [A('task.screens'), -14, -9, 'done', 100],
        [A('task.userTests'), -8, -4, 'done', 100],
      ]],
      [A('phase.build'), [
        [A('task.login'), -10, 1, 'doing', 80],
        [A('task.streaks'), -6, 4, 'doing', 50],
        [A('task.notifications'), 2, 9, 'todo', 0],
        [A('task.widget'), 10, 16, 'todo', 0],
      ]],
      [A('phase.testing'), [
        [A('task.beta'), -3, 12, 'doing', 30],
        [A('task.fixes'), 13, 22, 'todo', 0],
      ]],
      [A('phase.launch'), [
        [A('task.storeAssets'), 5, 14, 'todo', 0],
        [A('task.releaseNotes'), 15, 21, 'todo', 0],
        [A('task.storeReview'), 23, 27, 'todo', 0],
      ]],
    ],
    milestone: [A('task.launch'), 30],
    links: [
      [A('task.login'), A('task.notifications')], [A('task.streaks'), A('task.widget')],
      [A('task.beta'), A('task.fixes')], [A('task.storeAssets'), A('task.releaseNotes')],
      [A('task.fixes'), A('task.storeReview')], [A('task.storeAssets'), A('task.storeReview')], [A('task.widget'), A('task.storeReview')],
      [A('task.storeReview'), A('task.launch')], [A('task.releaseNotes'), A('task.launch')], [A('task.notifications'), A('task.launch')],
    ],
    anchors: {
      scope: A('phase.build'), login: A('task.login'), beta: A('task.beta'), store: A('task.storeAssets'),
      'release-notes': A('task.releaseNotes'), launch: A('task.launch'),
    },
    spans: [[-14, -4], [-10, 16], [-3, 22], [5, 27]],
    slack: { [A('task.storeReview')]: 2, [A('task.fixes')]: 2, [A('task.beta')]: 2, [A('task.widget')]: 8, [A('task.notifications')]: 20 },
    drag: A('task.login'), stretch: A('task.widget'), finish: A('task.streaks'), trash: A('task.storeReview'),
    rename: A('task.beta'), annotate: A('phase.launch'), file: A('task.screens'), move: A('task.fixes'),
  },
};
const EXAMPLES = Object.keys(STORIES);
const keysOf = (story) => [story.name, story.description,
  ...story.phases.flatMap(([phase, tasks]) => [phase, ...tasks.map(([key]) => key)]), story.milestone[0]];
const sizeOf = (story) => 1 + story.phases.length + story.phases.reduce((n, [, tasks]) => n + tasks.length, 0) + 1;

let people = 0;
/** An account, in a zone of its own. */
function person(tz = 'Europe/Madrid') {
  people += 1;
  const { id } = createUser({ username: `sample${people}`, display_name: `Sample ${people}` });
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ tz }), id);
  return get('SELECT * FROM users WHERE id = ?', id);
}

/** The host's calls: in the person's zone, each in a transaction, with what the host wrote down (string ids). */
function seed(user, example, locale = 'es') {
  const answer = inZoneOf(user, () => suite.database.tx(() => sampleData.seed({ user, userId: user.id, locale, today: todayFor(user), example })));
  assert.notEqual(typeof answer?.then, 'function', 'the seed is synchronous');
  return { ...answer, recorded: answer.items.map((item) => ({ type: item.type, id: String(item.id) })) };
}
function remove(user, recorded) {
  const answer = inZoneOf(user, () => suite.database.tx(() => sampleData.remove({ user, userId: user.id, items: recorded })));
  assert.notEqual(typeof answer?.then, 'function', 'the removal is synchronous');
  return answer.removed;
}
const allRecorded = (removed, made) => assert.deepEqual(removed.map((item) => `${item.type}:${item.id}`).sort(),
  made.recorded.map((item) => `${item.type}:${item.id}`).sort());

const projectOf = (made) => get('SELECT * FROM projects_projects WHERE id = ?', Number(made.items[0].id));
const tasksOf = (projectId) => all('SELECT * FROM projects_tasks WHERE project_id = ? ORDER BY id', projectId);
/** A task of the example by its key, in the language it was made in. */
const taskBy = (projectId, lang, key) => tasksOf(projectId).find((row) => row.title === CATALOGS[lang][key]);
/** What is left of a project: its row, tasks, links and team. */
const leftOf = (projectId) => ({
  project: Boolean(get('SELECT 1 AS x FROM projects_projects WHERE id = ?', projectId)),
  tasks: tasksOf(projectId).length,
  links: get('SELECT COUNT(*) AS n FROM dependencies WHERE project_id = ?', projectId).n,
  members: get('SELECT COUNT(*) AS n FROM project_members WHERE project_id = ?', projectId).n,
});
const NOTHING = { project: false, tasks: 0, links: 0, members: 0 };
/** A project of the person's own, with a task and one in its trash, and how it is now. */
function ownProject(user, name = 'Garden') {
  const own = store.createProject(user.id, { name, color: '#15803d', icon: '🌱' });
  store.createTask(own.id, user.id, { title: 'Plant the roses', end_date: '2026-12-01' });
  store.deleteTask(store.createTask(own.id, user.id, { title: 'Old idea' }).id, user.id);
  return { id: own.id, now: () => JSON.stringify([get('SELECT * FROM projects_projects WHERE id = ?', own.id), tasksOf(own.id)]) };
}
let files = 0;
/** A file on a task, on the disk as the suite keeps them. → its path on the disk. */
function attach(task, user) {
  files += 1;
  const relative = `${user.id}/sample-${files}.pdf`;
  const absolute = path.join(suite.uploads.dir, relative);
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, '%PDF-1.4\n');
  run('INSERT INTO projects_task_files (task_id, user_id, path, name, mime, size) VALUES (?, ?, ?, ?, ?, ?)',
    task.id, user.id, relative, 'plans.pdf', 'application/pdf', 9);
  return absolute;
}

/** The live notices published, and the deletion notices sent, while `fn` runs. */
function heard(fn) {
  const notices = [];
  const gone = [];
  const { publish } = suite.live;
  const { tellGone } = store.ownership;
  suite.live.publish = (notice) => { notices.push(notice); return publish(notice); };
  store.ownership.tellGone = (notice) => { gone.push(notice); return Promise.resolve(0); };
  try {
    fn();
  } finally {
    suite.live.publish = publish;
    store.ownership.tellGone = tellGone;
  }
  return { notices, gone };
}

for (const example of EXAMPLES) {
  const story = STORIES[example];

  test(`${example}, seeded in Spanish: the plan around today, as the story tells it, all the person’s`, () => {
    const user = person('Pacific/Auckland');
    const es = CATALOGS.es;
    // Their own project, by the very name the example takes: it is never touched.
    const own = ownProject(user, es[story.name]);
    const ownBefore = own.now();

    const today = todayFor(user);
    const made = seed(user, example);
    const day = (offset) => addDays(today, offset);
    const [openingKey, openingDay] = story.milestone;

    // The project.
    const project = projectOf(made);
    assert.deepEqual([project.name, project.description, project.icon, project.color, project.status],
      [es[story.name], es[story.description], story.icon, story.color, 'active']);
    assert.deepEqual([project.start_date, project.end_date, project.owner_id, project.deleted_at],
      [day(story.start), day(openingDay), user.id, null]);
    assert.equal(dayIn(zoneOf(user), isoInstant(project.created_at)), day(story.start), 'made on its first day');
    assert.deepEqual(all('SELECT user_id, role FROM project_members WHERE project_id = ?', project.id).map((m) => ({ ...m })),
      [{ user_id: user.id, role: 'owner' }]);

    // Its rows: the phases, then the milestone, at the top; the tasks inside the phases.
    const rows = tasksOf(project.id);
    assert.equal(rows.length, sizeOf(story) - 1);
    const top = rows.filter((row) => row.parent_id == null).sort((a, b) => a.sort_order - b.sort_order);
    assert.deepEqual(top.map((row) => row.title), [...story.phases.map(([phase]) => es[phase]), es[openingKey]]);
    for (const row of rows) {
      assert.deepEqual([row.created_by, row.updated_by, row.deleted_at], [user.id, user.id, null]);
      assert.equal(dayIn(zoneOf(user), isoInstant(row.created_at)), day(story.start));
    }
    story.phases.forEach(([phaseKey, tasks], i) => {
      const phase = top[i];
      assert.deepEqual([phase.is_milestone, phase.start_date, phase.end_date, phase.duration_days, phase.dates_locked],
        [0, null, null, null, 0], `${phaseKey}: its dates are its parts’`);
      const parts = rows.filter((row) => row.parent_id === phase.id).sort((a, b) => a.sort_order - b.sort_order);
      assert.deepEqual(parts.map((row) => row.title), tasks.map(([key]) => es[key]), phaseKey);
      tasks.forEach(([key, from, to, status, progress], j) => {
        const row = parts[j];
        assert.deepEqual([row.start_date, row.end_date, row.duration_days, row.status, row.progress, row.is_milestone],
          [day(from), day(to), null, status, progress, 0], key);
        if (status === 'done') {
          assert.equal(row.completed_by, user.id, key);
          assert.equal(dayIn(zoneOf(user), isoInstant(row.completed_at)), day(to), `${key} done on its last day`);
        } else {
          assert.equal(row.completed_at, null, key);
        }
      });
    });
    const opening = top.at(-1);
    assert.deepEqual([opening.is_milestone, opening.start_date, opening.end_date, opening.status], [1, day(openingDay), day(openingDay), 'todo']);

    // The links: finish to start, no lag, between tasks only.
    const titleOf = new Map(rows.map((row) => [row.id, row.title]));
    const deps = store.listDependencies(project.id);
    assert.deepEqual(deps.map((d) => [titleOf.get(d.predecessor_id), titleOf.get(d.successor_id), d.type, d.lag_days]).sort(),
      story.links.map(([a, b]) => [es[a], es[b], 'FS', 0]).sort());

    // What it says it made: the project and each of its rows, with no stamp; its anchors, cards the person may change.
    assert.deepEqual(made.items[0], { type: 'project', id: project.id });
    assert.equal(made.items.length, sizeOf(story));
    assert.deepEqual(made.items.slice(1).map((item) => Object.keys(item).join() + item.type), Array(rows.length).fill('type,idtask'));
    assert.deepEqual(new Set(made.items.slice(1).map((item) => item.id)), new Set(rows.map((row) => row.id)));
    assert.deepEqual(Object.keys(made.anchors).sort(), Object.keys(story.anchors).sort());
    for (const [name, key] of Object.entries(story.anchors)) {
      const { type, id } = made.anchors[name];
      assert.equal(type, 'task', name);
      assert.equal(titleOf.get(id), es[key], name);
      assert.equal(cards.task.editable(user, id), true, name);
      assert.equal(inZoneOf(user, () => cards.task.read(user, id)).title, es[key], name);
    }

    // As the app derives it: the phases wrap their parts, nothing in conflict, the milestone sets the end.
    const derived = inZoneOf(user, () => store.getProjectTasks(project.id));
    const shown = store.serializeTasks(derived);
    assert.deepEqual(shown.filter((task) => task.has_children).map((task) => [task.title, task.start_date, task.end_date]),
      story.phases.map(([phase], i) => [es[phase], day(story.spans[i][0]), day(story.spans[i][1])]));
    assert.deepEqual(shown.flatMap((task) => task.conflicts), []);
    const schedule = computeSchedule(derived.filter((task) => !task.has_children), deps);
    assert.deepEqual(schedule.conflicts, []);
    assert.equal(schedule.hasCycle, false);
    assert.deepEqual(shown.filter((task) => task.critical && !task.has_children).map((task) => task.title), [es[openingKey]],
      'what sets the end is the milestone; the work before it has slack');
    const slack = new Map(shown.map((task) => [task.title, task.slack]));
    for (const [key, days] of Object.entries(story.slack)) assert.equal(slack.get(es[key]), days, key);
    const leaves = sizeOf(story) - 1 - story.phases.length;
    const summary = inZoneOf(user, () => store.serializeProject(project, user.id, { tasks: derived }));
    assert.deepEqual([summary.total, summary.done_count, summary.conflict_count, summary.overdue_count, summary.slip, summary.actual_start, summary.actual_end],
      [leaves, 2, 0, 0, 0, day(story.start), day(openingDay)]);

    // As the chart draws it: the rows in tree order, a bracket per phase, a bar per task, one diamond,
    // an arrow per link with none broken, and today's line inside the bars of the work under way.
    const critical = new Set(shown.filter((task) => task.critical).map((task) => task.id));
    const links = deps.map((d) => ({ ...d, critical: critical.has(d.predecessor_id) && critical.has(d.successor_id), conflict: false }));
    const model = buildModel(shown, links, { zoom: 'week', today, minWidth: 1200 });
    assert.deepEqual(model.rows.map((row) => [row.title, row.depth]), [
      ...story.phases.flatMap(([phase, tasks]) => [[es[phase], 0], ...tasks.map(([key]) => [es[key], 1])]), [es[openingKey], 0],
    ]);
    const kinds = (kind) => model.bars.filter((bar) => bar.kind === kind);
    assert.equal(kinds('phase').length, story.phases.length);
    assert.equal(kinds('bar').length, leaves - 1);
    assert.deepEqual(kinds('milestone').map((bar) => bar.start_date), [day(openingDay)]);
    assert.equal(model.arrows.length, story.links.length);
    assert.ok(model.arrows.every((arrow) => !arrow.conflict && arrow.d));
    assert.notEqual(model.todayX, null);
    const inside = (bar) => bar.x <= model.todayX && model.todayX < bar.x + bar.width;
    const underWay = model.bars.filter((bar) => bar.kind === 'bar' && shown.find((task) => task.id === bar.id).status === 'doing');
    assert.equal(underWay.length, story.phases.flatMap(([, tasks]) => tasks).filter((task) => task[3] === 'doing').length);
    for (const bar of underWay) assert.ok(inside(bar), bar.title);
    kinds('phase').forEach((bar, i) => assert.equal(inside(bar), story.spans[i][0] <= 0 && story.spans[i][1] >= 0, bar.title));

    // Nothing of theirs changed; taken away, the example goes and their project of the same name stays.
    assert.equal(own.now(), ownBefore);
    allRecorded(remove(user, made.recorded), made);
    assert.equal(own.now(), ownBefore);
  });

  test(`${example}, removed right after: all of it goes for good, nothing in a trash, the account’s own things stay`, () => {
    const user = person();
    const own = ownProject(user);
    const before = own.now();
    const made = seed(user, example);
    const projectId = projectOf(made).id;
    let removed;
    const { notices, gone } = heard(() => { removed = remove(user, made.recorded); });
    allRecorded(removed, made);
    assert.deepEqual(leftOf(projectId), NOTHING);
    assert.deepEqual(store.trashedProjects(user).projects, []);
    assert.equal(get('SELECT COUNT(*) AS n FROM projects_tasks WHERE id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))',
      JSON.stringify(made.recorded.map((item) => item.id))).n, 0);
    // Their tabs hear the project went, as when one is purged from the trash; nobody else was in it.
    assert.ok(notices.some((notice) => notice.data?.type === 'project' && notice.audience?.includes(user.id)), JSON.stringify(notices));
    assert.deepEqual(gone, []);
    assert.equal(own.now(), before);
    // Removing again: what is already gone counts as removed.
    allRecorded(remove(user, made.recorded), made);
  });

  test(`${example}, written in and added to: still all of it goes, and nothing outside it`, () => {
    const user = person();
    const own = ownProject(user);
    const before = own.now();
    const made = seed(user, example);
    const projectId = projectOf(made).id;
    const task = (key) => taskBy(projectId, 'es', key);
    store.updateTask(task(story.rename).id, user.id, { title: 'Renamed by its owner' });
    store.updateTask(task(story.annotate).id, user.id, { notes: 'Notes of their own' });
    store.updateProject(projectId, user.id, { name: 'Our plan', description: 'Ours now.' });
    const mine = store.createTask(projectId, user.id, { title: 'A task of their own', parent_id: task(story.annotate).id });
    store.deleteTask(store.createTask(projectId, user.id, { title: 'Thrown away' }).id, user.id);
    const onSample = attach(task(story.file), user);
    const onMine = attach(mine, user);
    const removed = remove(user, made.recorded);
    allRecorded(removed, made);
    assert.deepEqual(leftOf(projectId), NOTHING);
    assert.equal(get('SELECT 1 AS x FROM projects_tasks WHERE id = ?', mine.id), undefined);
    assert.equal(existsSync(onSample), false, 'a file on a task of it leaves the disk');
    assert.equal(existsSync(onMine), false, 'and one on their own task in it too');
    assert.equal(get('SELECT COUNT(*) AS n FROM projects_task_files WHERE user_id = ?', user.id).n, 0);
    assert.deepEqual(store.trashedProjects(user).projects, []);
    assert.equal(own.now(), before);
  });

  test(`${example}, shared: it goes for the team too, and they are told as when its owner deletes it`, () => {
    const user = person();
    const teammate = person();
    const theirs = ownProject(teammate, 'Teammate’s own');
    const theirsBefore = theirs.now();
    const made = seed(user, example);
    const project = projectOf(made);
    run('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)', project.id, teammate.id, 'member');
    store.createTask(project.id, teammate.id, { title: 'Added by the teammate' });
    let removed;
    const { notices, gone } = heard(() => { removed = remove(user, made.recorded); });
    allRecorded(removed, made);
    assert.deepEqual(leftOf(project.id), NOTHING);
    assert.ok(notices.some((notice) => notice.data?.type === 'project' && notice.audience?.includes(teammate.id)), JSON.stringify(notices));
    assert.deepEqual(gone.map(({ kind, name, icon, actorId, audience }) => ({ kind, name, icon, actorId, audience })),
      [{ kind: 'project', name: project.name, icon: project.icon, actorId: user.id, audience: [teammate.id] }]);
    assert.equal(theirs.now(), theirsBefore);
  });

  test(`${example}, a task of it found in a project of the person’s own: it goes, with what hangs from it, and only that`, () => {
    const user = person();
    const own = ownProject(user);
    const made = seed(user, example);
    const projectId = projectOf(made).id;
    const stray = taskBy(projectId, 'es', story.move);
    // No way of the app's moves a task to another project: here it is put there by hand.
    run('UPDATE projects_tasks SET project_id = ?, parent_id = NULL WHERE id = ?', own.id, stray.id);
    run('DELETE FROM dependencies WHERE predecessor_id = ? OR successor_id = ?', stray.id, stray.id);
    const under = store.createTask(own.id, user.id, { title: 'A part of it', parent_id: stray.id });
    const file = attach(under, user);
    const before = tasksOf(own.id).filter((row) => ![stray.id, under.id].includes(row.id)).map((row) => row.id);
    allRecorded(remove(user, made.recorded), made);
    assert.deepEqual(leftOf(projectId), NOTHING);
    assert.equal(get('SELECT 1 AS x FROM projects_tasks WHERE id = ?', under.id), undefined);
    assert.equal(existsSync(file), false);
    assert.deepEqual(tasksOf(own.id).map((row) => row.id), before, 'the rest of their project stays');
  });

  test(`${example}, only used —bars dragged, tasks finished, reordered, moved, thrown away— all of it goes`, async (t) => {
    await t.test('used as a plan is used', () => {
      const user = person();
      const made = seed(user, example);
      const projectId = projectOf(made).id;
      const task = (key) => taskBy(projectId, 'es', key);
      inZoneOf(user, () => {
        store.shiftTask(task(story.drag).id, user.id, 3);
        const stretched = task(story.stretch);
        store.updateTask(stretched.id, user.id, { start_date: addDays(stretched.start_date, 3), end_date: addDays(stretched.end_date, 5), anchor: 'dates' });
        store.updateTask(task(story.finish).id, user.id, { status: 'done' });
        const [first, second] = story.phases;
        const parts = (key) => tasksOf(projectId).filter((row) => row.parent_id === task(key).id).map((row) => row.id);
        store.reorderTasks(projectId, task(first[0]).id, parts(first[0]).reverse());
        store.moveTask(task(story.move).id, user.id, { parent_id: task(second[0]).id });
        store.reschedule(projectId, user.id, { apply: true });
        store.updateProject(projectId, user.id, { icon: '🥐' });
        store.deleteTask(task(story.trash).id, user.id);
      });
      allRecorded(remove(user, made.recorded), made);
      assert.deepEqual(leftOf(projectId), NOTHING);
      assert.deepEqual(store.trashedProjects(user).projects, []);
    });
    await t.test('the project thrown in the trash: purged from there', () => {
      const user = person();
      const made = seed(user, example);
      const project = projectOf(made);
      store.trashProject(project, user.id);
      assert.equal(store.trashedProjects(user).projects.length, 1);
      allRecorded(remove(user, made.recorded), made);
      assert.deepEqual(leftOf(project.id), NOTHING);
      assert.deepEqual(store.trashedProjects(user).projects, []);
    });
    await t.test('a task purged by hand already: counted as removed with the rest', () => {
      const user = person();
      const made = seed(user, example);
      const projectId = projectOf(made).id;
      const first = taskBy(projectId, 'es', story.phases[0][1][0][0]);
      store.deleteTask(first.id, user.id);
      store.purgeTask(first.id, user.id);
      allRecorded(remove(user, made.recorded), made);
      assert.deepEqual(leftOf(projectId), NOTHING);
    });
  });

  test(`${example}, the five languages: every text from that language’s catalog`, () => {
    const keys = keysOf(story);
    for (const lang of LANGS) {
      for (const key of keys) assert.equal(typeof CATALOGS[lang][key], 'string', `${lang}: ${key}`);
    }
    for (const lang of LANGS) {
      const catalog = CATALOGS[lang];
      const user = person();
      const made = seed(user, example, lang);
      const project = projectOf(made);
      assert.deepEqual([project.name, project.description], [catalog[story.name], catalog[story.description]], lang);
      assert.deepEqual(tasksOf(project.id).map((row) => row.title).sort(), keys.slice(2).map((key) => catalog[key]).sort(), lang);
      for (const [name, key] of Object.entries(story.anchors)) {
        assert.equal(get('SELECT title FROM projects_tasks WHERE id = ?', made.anchors[name].id).title, catalog[key], `${lang}: ${name}`);
      }
      allRecorded(remove(user, made.recorded), made);
    }
  });

  test(`${example}, a Free account at its cap of active projects still gets it`, () => {
    const user = person();
    for (let i = 1; i <= 10; i += 1) store.createProject(user.id, { name: `Plan ${i}`, color: '#2564cf', icon: '📁' });
    assert.throws(() => store.createProject(user.id, { name: 'One more', color: '#2564cf', icon: '📁' }),
      (err) => err.status === 402 && err.code === 'plan_limit');
    const made = seed(user, example);
    assert.equal(projectOf(made).status, 'active');
    assert.equal(tasksOf(projectOf(made).id).length, sizeOf(story) - 1);
    assert.equal(store.activeProjectsOf(user.id), 11);
    allRecorded(remove(user, made.recorded), made);
    assert.equal(store.activeProjectsOf(user.id), 10);
  });
}

test('two accounts at once, each with an example: neither sees nor touches the other’s', () => {
  const ann = person();
  const bob = person('America/New_York');
  const annMade = seed(ann, 'cafe');
  const annProject = projectOf(annMade).id;
  const annNow = () => JSON.stringify([projectOf(annMade), tasksOf(annProject), store.listDependencies(annProject)]);
  const annBefore = annNow();
  const bobMade = seed(bob, 'app', 'en');
  const bobProject = projectOf(bobMade).id;
  const ids = (made) => new Set(made.recorded.map((item) => `${item.type}:${item.id}`));
  assert.equal([...ids(annMade)].filter((key) => ids(bobMade).has(key)).length, 0);
  assert.deepEqual(store.visibleProjects(bob.id).map((p) => p.id), [bobProject]);
  assert.deepEqual(store.visibleProjects(ann.id).map((p) => p.id), [annProject]);

  // Bob's removal takes his; someone else's items given to him take nothing of Ann's.
  allRecorded(remove(bob, bobMade.recorded), bobMade);
  assert.deepEqual(remove(bob, annMade.recorded), []);
  assert.equal(annNow(), annBefore);
  allRecorded(remove(ann, annMade.recorded), annMade);
  assert.deepEqual(leftOf(annProject), NOTHING);
});

test('an example that isn’t one of the two is refused, and nothing is made', () => {
  const user = person();
  for (const example of ['garden', undefined, null, '', 'constructor', '__proto__', 'CAFE']) {
    assert.throws(() => seed(user, example), (err) => err.status === 400 && err.code === 'field_invalid', String(example));
  }
  assert.deepEqual(store.visibleProjects(user.id), []);
});
