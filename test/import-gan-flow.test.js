/**
 * A GanttProject file brought into a real Projects (POST /api/import, server/import.js): the file
 * converted as the browser converts it (public/js/import/gan.js), the dry run, the import, the
 * ends worked out from the file's calendar kept as they are, the links, the responsible one as the
 * assignee and only them, and the same file again bringing nothing. A server of its own on the
 * suite's plans (PLANS=cronum-work), with a temporary data folder.
 *
 *   npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp, client } from '../server/suite/tools/test-kit.mjs';
import { convertGan, SOURCE } from '../public/js/import/gan.js';
import { piecesOf } from '../public/js/import/pieces.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(readFileSync(path.join(ROOT, 'public', 'i18n', 'en.json'), 'utf8'));
const words = { people: catalog['import.gan.notes.people'], outline: catalog['import.gan.notes.outline'], link: catalog['import.notes.link'] };
const fixture = (name) => convertGan(readFileSync(path.join(ROOT, 'test', 'fixtures', 'gan', `${name}.gan`), 'utf8'),
  { fileName: `${name}.gan`, words });

test('bringing a GanttProject file into Projects', async (t) => {
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
    env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', PLANS: 'cronum-work', DIGEST_HOUR: '24' },
  });
  t.after(app.stop);
  assert.ok(!app.down, app.log);
  const as = () => client(app.base, { cookieName: 'proyectos_sid' });
  const root = as();
  await root('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  // The person who brings the file is one of the sample's people, by name.
  const made = await root('POST', '/api/admin/users', { username: 'michelangelo', display_name: 'Michelangelo', password: 'michel-secret-1' });
  assert.ok(made.status < 300, JSON.stringify(made.data));
  const me = as();
  await me('POST', '/api/auth/login', { username: 'michelangelo', password: 'michel-secret-1' });
  const myId = (await me('GET', '/api/me')).data.id ?? (await me('GET', '/api/me')).data.user?.id;

  const { bundle } = fixture('house-building');
  const send = (body) => me('POST', '/api/import', body);
  const [whole] = piecesOf(bundle, 'run-house-0001', { source: SOURCE });
  assert.equal(whole.source, 'ganttproject');

  await t.test('the dry run says what would come and writes nothing', async () => {
    const res = await send({ ...whole, dry_run: true });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual(res.data.project, { id: null, name: 'house-building', created: true });
    assert.deepEqual([res.data.counts.tasks, res.data.counts.phases, res.data.counts.milestones, res.data.counts.dependencies], [20, 4, 4, 17]);
    assert.equal((await me('GET', '/api/projects')).data.length, 0);
  });

  let projectId;
  let ids;
  await t.test('the import makes the project with its tree, the ends GanttProject draws and its links', async () => {
    const res = await send(whole);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.project.created, true);
    projectId = res.data.project.id;
    ids = new Map(res.data.tasks.map(({ ref, id }) => [ref, id]));
    const view = (await me('GET', `/api/projects/${projectId}/tasks`)).data;
    const byId = new Map(view.tasks.map((task) => [task.id, task]));
    const phases = new Set(bundle.tasks.map((task) => task.parent_ref).filter(Boolean));
    for (const task of bundle.tasks) {
      const here = byId.get(ids.get(task.ref));
      assert.equal(here.parent_id ?? null, task.parent_ref ? ids.get(task.parent_ref) : null, task.title);
      // A phase's days are its tasks', as for any phase: "Architectural design" reaches its milestone.
      if (phases.has(task.ref)) continue;
      assert.deepEqual([here.title, here.start_date, here.end_date, Boolean(here.is_milestone)],
        [task.title, task.start_date, task.end_date, task.is_milestone], task.title);
    }
    // "Create draft of architecture": ten working days from Monday 30 November, two weekends between.
    assert.deepEqual([byId.get(ids.get('9')).start_date, byId.get(ids.get('9')).end_date, byId.get(ids.get('9')).status],
      ['2026-11-30', '2026-12-11', 'done']);
    const links = view.dependencies.map((d) => `${d.predecessor_id}>${d.successor_id} ${d.type} ${d.lag_days}`).sort();
    const expected = bundle.dependencies.map((d) => `${ids.get(d.predecessor_ref)}>${ids.get(d.successor_ref)} ${d.type} ${d.lag_days}`).sort();
    assert.deepEqual(links, expected);
    assert.equal(links.length, 17);
  });

  await t.test('the responsible one is the assignee, and only them: a helper never takes the task', async () => {
    const view = (await me('GET', `/api/projects/${projectId}/tasks`)).data;
    const task = (ref) => view.tasks.find((row) => row.id === ids.get(ref));
    // Responsible, with Jack House helping: Michelangelo's, and the notes name both.
    assert.equal(task('9').assignee_id, myId);
    assert.equal(task('9').notes, 'People in GanttProject: Michelangelo, Jack House');
    // Responsible alone: Michelangelo's, nothing added.
    assert.equal(task('10').assignee_id, myId);
    assert.equal(task('10').notes ?? null, null);
    // Jack House responsible, Michelangelo helping: nobody's, though Michelangelo is here.
    assert.equal(task('12').assignee_id ?? null, null);
    assert.equal(task('12').notes, 'People in GanttProject: Jack House, Michelangelo');
    // Jack House alone, who isn't here: nobody's, named in the notes.
    assert.equal(task('13').assignee_id ?? null, null);
    assert.equal(task('13').notes, 'People in GanttProject: Jack House');
  });

  await t.test('the scheduler leaves the dates alone, and the same file again brings nothing', async () => {
    const before = (await me('GET', `/api/projects/${projectId}/tasks`)).data.tasks.map((task) => [task.id, task.start_date, task.end_date]);
    await me('POST', `/api/projects/${projectId}/reschedule`, { apply: false });
    const after = (await me('GET', `/api/projects/${projectId}/tasks`)).data.tasks.map((task) => [task.id, task.start_date, task.end_date]);
    assert.deepEqual(after, before);
    const again = await send({ ...whole, import_id: 'run-house-0002', dry_run: true });
    assert.deepEqual([again.data.project.id, again.data.project.created, again.data.counts.tasks, again.data.skipped.tasks],
      [projectId, false, 0, 20]);
  });

  await t.test('a file with four levels, holidays and every link type, in pieces', async () => {
    const { bundle: fair } = fixture('science-fair');
    let id = null;
    for (const piece of piecesOf(fair, 'run-fair-00001', { source: SOURCE, maxTasks: 4 })) {
      const res = await send(piece);
      assert.equal(res.status, 200, JSON.stringify(res.data));
      id ??= res.data.project.id;
    }
    const view = (await me('GET', `/api/projects/${id}/tasks`)).data;
    assert.equal(view.project.name, 'Science fair');
    assert.equal(view.tasks.length, 11);
    const byTitle = new Map(view.tasks.map((task) => [task.title, task]));
    assert.equal(byTitle.get('Buy wood').parent_id, byTitle.get('Build the stands').id);
    assert.deepEqual([byTitle.get('Buy wood').start_date, byTitle.get('Buy wood').end_date], ['2027-03-15', '2027-03-22']);
    assert.deepEqual(view.dependencies.map((d) => d.type).sort(), ['FF', 'FS', 'FS', 'FS', 'SF', 'SS']);
  });
});
