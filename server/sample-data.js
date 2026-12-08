/**
 * Projects' part of Cronum Work's examples (suite-core sample-data.js, createModule().sampleData):
 * with one button in Settings someone gets a whole plan to try the Gantt chart on, and with
 * another it goes. Two stories to choose from, each one project of four phases, its tasks and a
 * milestone at the end, linked by "when it finishes" dependencies with none broken, dated around
 * the person's today so that its line falls inside the bars of the work under way:
 *
 * - `cafe`: the opening of a small café in five weeks;
 * - `app`: a small team shipping version 1.0 of a habit app in a month.
 *
 * Every text comes from the catalogs (`sample.cafe.…`, `sample.app.…`), in the language asked for.
 * Each story is a table here (STORIES); one engine makes either.
 *
 * Made with the store's own functions (createProject, createTasks, createDependency), so it is
 * checked, ordered and announced as anything the person makes; the plan's cap of active projects
 * is left out, so the example fits any account. What they can't say is written after: when it was
 * made (the project's first day) and when the finished tasks were done (on their last day).
 *
 * Taking it away deletes all of it, whatever the person changed or added inside it (Settings warns
 * before): the project goes for good, with its tasks, its trash, its links, its files and its team,
 * as a project purged from the trash does, and whoever it was shared with is told as when its owner
 * deletes it. A task of the example still somewhere else goes too, with what hangs from it.
 *
 * Both are synchronous: the host runs each in a transaction of its own, in the person's zone.
 */
import { all, get, run } from './db.js';
import { badRequest } from './http-utils.js';
import { createProject, createTasks, createDependency, removeProject, ownership } from './store.js';
import { publish } from './events.js';
import { translator } from './i18n.js';
import { suite } from './platform.js';
import { addDays, currentZone, dayStart } from './suite/time.js';
import { kitColor } from './suite/web/palette.js';

/**
 * The stories, by days from today (both ends in, as the chart counts them). A phase holds its
 * tasks; `after`: the tasks one waits for, finish to start; `anchor`: its part in the story, for
 * the host to link it with the things of the same name in the other modules. The milestone comes
 * after the phases, on the project's target day.
 */
const STORIES = {
  cafe: {
    name: 'sample.cafe.project',
    description: 'sample.cafe.projectDescription',
    // The kit's brown, a coffee one.
    color: kitColor('brown').hex,
    icon: '☕',
    start: -14,
    phases: [
      {
        title: 'sample.cafe.phase.works',
        anchor: 'works',
        tasks: [
          { id: 'lease', title: 'sample.cafe.task.lease', from: -14, to: -13, status: 'done' },
          { id: 'plans', title: 'sample.cafe.task.plans', from: -12, to: -6, status: 'done' },
          { id: 'electrical', title: 'sample.cafe.task.electrical', from: -3, to: 5, status: 'doing', progress: 40, anchor: 'electricity' },
          { id: 'paint', title: 'sample.cafe.task.paint', from: 6, to: 13, after: ['electrical'] },
          { id: 'furniture', title: 'sample.cafe.task.furniture', from: 14, to: 19, after: ['paint'] },
        ],
      },
      {
        title: 'sample.cafe.phase.permits',
        tasks: [
          { id: 'licence', title: 'sample.cafe.task.licence', from: -10, to: 3, status: 'doing', progress: 70 },
          { id: 'health', title: 'sample.cafe.task.health', from: 4, to: 10, after: ['licence'] },
        ],
      },
      {
        title: 'sample.cafe.phase.menu',
        tasks: [
          { id: 'coffee', title: 'sample.cafe.task.coffee', from: -7, to: 3, status: 'doing', progress: 60, anchor: 'coffee' },
          { id: 'menu', title: 'sample.cafe.task.menu', from: 4, to: 10, after: ['coffee'], anchor: 'menu' },
          { id: 'recipes', title: 'sample.cafe.task.recipes', from: 11, to: 22, after: ['menu'] },
        ],
      },
      {
        title: 'sample.cafe.phase.brand',
        tasks: [
          { id: 'logo', title: 'sample.cafe.task.logo', from: -5, to: 2, status: 'doing', progress: 80 },
          { id: 'sign', title: 'sample.cafe.task.sign', from: 3, to: 14, after: ['logo'], anchor: 'sign' },
          { id: 'countdown', title: 'sample.cafe.task.countdown', from: 15, to: 33, after: ['logo'], anchor: 'social' },
        ],
      },
    ],
    // Opening day, once the works, the permits, the menu and the sign are ready.
    milestone: { title: 'sample.cafe.task.opening', day: 35, after: ['furniture', 'health', 'recipes', 'sign'], anchor: 'opening' },
  },
  app: {
    name: 'sample.app.project',
    description: 'sample.app.projectDescription',
    // The kit's blue, a calm one.
    color: kitColor('blue').hex,
    icon: '📱',
    start: -14,
    phases: [
      {
        title: 'sample.app.phase.design',
        tasks: [
          { id: 'screens', title: 'sample.app.task.screens', from: -14, to: -9, status: 'done' },
          { id: 'userTests', title: 'sample.app.task.userTests', from: -8, to: -4, status: 'done' },
        ],
      },
      {
        title: 'sample.app.phase.build',
        anchor: 'scope',
        tasks: [
          { id: 'login', title: 'sample.app.task.login', from: -10, to: 1, status: 'doing', progress: 80, anchor: 'login' },
          { id: 'streaks', title: 'sample.app.task.streaks', from: -6, to: 4, status: 'doing', progress: 50 },
          { id: 'notifications', title: 'sample.app.task.notifications', from: 2, to: 9, after: ['login'] },
          { id: 'widget', title: 'sample.app.task.widget', from: 10, to: 16, after: ['streaks'] },
        ],
      },
      {
        title: 'sample.app.phase.testing',
        tasks: [
          { id: 'beta', title: 'sample.app.task.beta', from: -3, to: 12, status: 'doing', progress: 30, anchor: 'beta' },
          { id: 'fixes', title: 'sample.app.task.fixes', from: 13, to: 22, after: ['beta'] },
        ],
      },
      {
        title: 'sample.app.phase.launch',
        tasks: [
          { id: 'storeAssets', title: 'sample.app.task.storeAssets', from: 5, to: 14, anchor: 'store' },
          { id: 'releaseNotes', title: 'sample.app.task.releaseNotes', from: 15, to: 21, after: ['storeAssets'], anchor: 'release-notes' },
          { id: 'storeReview', title: 'sample.app.task.storeReview', from: 23, to: 27, after: ['fixes', 'storeAssets', 'widget'] },
        ],
      },
    ],
    // Version 1.0 out, once the stores have reviewed it, its notes are written and it tells people things.
    milestone: { title: 'sample.app.task.launch', day: 30, after: ['storeReview', 'releaseNotes', 'notifications'], anchor: 'launch' },
  },
};

const HOUR = 3600 * 1000;

/**
 * An hour of a day where the person is, as SQLite writes its own instants (`datetime('now')`,
 * UTC 'YYYY-MM-DD HH:MM:SS'), which is what the daily summary and the burndown read back in
 * their zone.
 */
const at = (day, hour) => new Date(dayStart(currentZone(), day) + hour * HOUR)
  .toISOString().replace('T', ' ').slice(0, 19);

/**
 * Makes `example` in `userId`'s account, in `locale`, around `today`. → { items, anchors }.
 * An example that isn't one of STORIES is refused before anything is made.
 */
function seed({ userId, locale, today, example }) {
  const story = Object.hasOwn(STORIES, example) ? STORIES[example] : null;
  if (!story) throw badRequest('field_invalid', { field: 'example' });
  const t = translator(locale);
  const day = (offset) => addDays(today, offset);
  const { milestone } = story;

  const project = createProject(userId, {
    name: t(story.name),
    description: t(story.description),
    color: story.color,
    icon: story.icon,
    status: 'active',
    start_date: day(story.start),
    end_date: day(milestone.day),
  }, { capped: false });

  // The phases and, after them, the milestone; then each phase's tasks, in the order told.
  const top = createTasks(project.id, userId, [
    ...story.phases.map((phase) => ({ title: t(phase.title) })),
    { title: t(milestone.title), start_date: day(milestone.day), end_date: day(milestone.day), is_milestone: true },
  ]);
  const phases = top.slice(0, story.phases.length);
  const end = top[story.phases.length];
  const plan = story.phases.flatMap((phase, i) => phase.tasks.map((task) => ({ ...task, parent: phases[i] })));
  const tasks = createTasks(project.id, userId, plan.map((task) => ({
    title: t(task.title),
    parent_id: task.parent.id,
    start_date: day(task.from),
    end_date: day(task.to),
    status: task.status || 'todo',
    progress: task.status === 'done' ? 100 : task.progress || 0,
  })));
  const byId = new Map(plan.map((task, i) => [task.id, tasks[i]]));

  // Its links: only between tasks, now that they all are there.
  for (const [successor, before] of [...plan.map((task) => [byId.get(task.id), task.after]), [end, milestone.after]]) {
    for (const name of before || []) {
      createDependency(project.id, { predecessor_id: byId.get(name).id, successor_id: successor.id, type: 'FS', lag_days: 0 });
    }
  }

  // Made on its first day; what is done, finished in the evening of its last.
  const made = at(day(story.start), 9);
  run('UPDATE projects_projects SET created_at = ? WHERE id = ?', made, project.id);
  run('UPDATE projects_tasks SET created_at = ? WHERE project_id = ?', made, project.id);
  for (const task of plan) {
    if (task.status !== 'done') continue;
    const finished = at(day(task.to), 18);
    run('UPDATE projects_tasks SET completed_at = ?, completed_by = ?, updated_at = ? WHERE id = ?',
      finished, userId, finished, byId.get(task.id).id);
  }

  const anchors = {};
  story.phases.forEach((phase, i) => { if (phase.anchor) anchors[phase.anchor] = { type: 'task', id: phases[i].id }; });
  for (const task of plan) if (task.anchor) anchors[task.anchor] = { type: 'task', id: byId.get(task.id).id };
  anchors[milestone.anchor] = { type: 'task', id: end.id };
  return {
    items: [
      { type: 'project', id: project.id },
      ...phases.flatMap((phase, i) => [phase, ...story.phases[i].tasks.map((task) => byId.get(task.id))])
        .concat(end).map((task) => ({ type: 'task', id: task.id })),
    ],
    anchors,
  };
}

/**
 * Destroys a task wherever it is, in its project's trash too, with what hangs from it (its parts,
 * links and files), as its project's own purge would. → whether there was one.
 */
function destroyTask(taskId, userId) {
  const row = get('SELECT id, project_id FROM projects_tasks WHERE id = ?', taskId);
  if (!row) return false;
  const family = all(`WITH RECURSIVE family(id) AS (
      SELECT ? UNION SELECT t.id FROM projects_tasks t JOIN family f ON t.parent_id = f.id)
    SELECT id FROM family`, taskId).map((r) => r.id);
  for (const id of family) {
    for (const file of all('SELECT path FROM projects_task_files WHERE task_id = ?', id)) suite.uploads.remove(file.path);
  }
  run('DELETE FROM projects_tasks WHERE id = ?', taskId);
  for (const id of family) suite.links?.changed('task', id);
  run("UPDATE projects_projects SET updated_at = datetime('now') WHERE id = ?", row.project_id);
  publish({ type: 'change', projectId: row.project_id, by: userId });
  return true;
}

/**
 * Takes the example away from `userId`: each project of it goes for good with everything in it,
 * whatever they changed or added there; a task of it found anywhere else goes too. Only what is
 * theirs: a project someone else owns by now is left. → { removed: [{ type, id }] }: every
 * recorded thing that is not there any more, gone before included.
 */
function remove({ userId, items }) {
  for (const item of items.filter((entry) => entry.type === 'project')) {
    const project = get('SELECT * FROM projects_projects WHERE id = ?', Number(item.id));
    if (!project || project.owner_id !== userId) continue;
    // Whoever else was in its team is told, by push and by email, as when its owner deletes it.
    const team = all('SELECT user_id FROM project_members WHERE project_id = ? AND user_id <> ?', project.id, userId)
      .map((m) => m.user_id);
    // As a project purged from the trash: its files leave the disk, its rows, links and team go.
    publish({ type: 'project', userIds: [userId, ...removeProject(project.id)], by: userId });
    if (team.length) {
      ownership.tellGone({ kind: 'project', name: project.name, icon: project.icon, actorId: userId, audience: team, tag: `gone-${project.id}` })
        ?.catch?.((err) => console.error(`[projects] telling a sample project's team: ${err?.message || err}`));
    }
  }
  // A task of it that is still somewhere of theirs (a project of the person's own).
  for (const item of items.filter((entry) => entry.type === 'task')) {
    const where = get(`SELECT p.owner_id FROM projects_tasks t JOIN projects_projects p ON p.id = t.project_id
                       WHERE t.id = ?`, Number(item.id));
    if (where?.owner_id === userId) destroyTask(Number(item.id), userId);
  }
  const there = (item) => Boolean(item.type === 'project'
    ? get('SELECT 1 AS x FROM projects_projects WHERE id = ?', Number(item.id))
    : get('SELECT 1 AS x FROM projects_tasks WHERE id = ?', Number(item.id)));
  return { removed: items.filter((item) => !there(item)).map(({ type, id }) => ({ type, id })) };
}

export const sampleData = { seed, remove };
