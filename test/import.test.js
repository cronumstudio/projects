/**
 * A Microsoft Project file brought into a real Projects (POST /api/import, server/import.js): the
 * file converted as the browser converts it (public/js/import/mspdi.js), the dry run, the import,
 * the dates as they were with nothing rescheduled, the links, who each task went to, a newer file
 * of the same project adding only what is new, a big one in pieces, the plan's room and a bundle
 * the server refuses. A server of its own on the suite's plans (PLANS=cronum-work), with a
 * temporary data folder.
 *
 *   npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp, client } from '../server/suite/tools/test-kit.mjs';
import { convertMspdi } from '../public/js/import/mspdi.js';
import { piecesOf } from '../public/js/import/pieces.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(readFileSync(path.join(ROOT, 'public', 'i18n', 'en.json'), 'utf8'));
const words = Object.fromEntries(['people', 'deadline', 'link', 'outline'].map((key) => [key, catalog[`import.notes.${key}`]]));
const fixture = (name) => convertMspdi(readFileSync(path.join(ROOT, 'test', 'fixtures', 'mspdi', `${name}.xml`), 'utf8'),
  { fileName: `${name}.xml`, words });

test('bringing a Microsoft Project file into Projects', async (t) => {
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
    env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', PLANS: 'cronum-work', DIGEST_HOUR: '24' },
  });
  t.after(app.stop);
  assert.ok(!app.down, app.log);
  const as = () => client(app.base, { cookieName: 'proyectos_sid' });
  const root = as();
  await root('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  const made = await root('POST', '/api/admin/users', { username: 'ana', display_name: 'Ana García', password: 'ana-secret-1' });
  assert.ok(made.status < 300, JSON.stringify(made.data));
  const ana = as();
  await ana('POST', '/api/auth/login', { username: 'ana', password: 'ana-secret-1' });

  const { bundle } = fixture('office-move');
  const send = (body) => ana('POST', '/api/import', body);
  const whole = { ...piecesOf(bundle, 'run-office-0001')[0] };

  await t.test('the dry run says what would come and writes nothing', async () => {
    const res = await send({ ...whole, dry_run: true });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual(res.data.project, { id: null, name: 'Office move', created: true });
    assert.equal(res.data.counts.tasks, 12);
    assert.equal(res.data.counts.dependencies, 8);
    assert.equal(res.data.limits, null);
    assert.deepEqual(res.data.room, { feature: 'projects.max', limit: 10, current: 0 });
    assert.equal((await ana('GET', '/api/projects')).data.length, 0);
  });

  let projectId;
  await t.test('the import makes the project with its tree, its dates as they are and its links', async () => {
    const res = await send(whole);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.project.created, true);
    assert.equal(res.data.tasks.length, 12);
    assert.equal(res.data.counts.dependencies, 8);
    projectId = res.data.project.id;
    const view = (await ana('GET', `/api/projects/${projectId}/tasks`)).data;
    assert.equal(view.project.name, 'Office move');
    assert.equal(view.project.description, 'Move the team to the new office.');
    const ids = new Map(res.data.tasks.map(({ ref, id }) => [ref, id]));
    const byId = new Map(view.tasks.map((task) => [task.id, task]));
    // Every task's dates are the file's: nothing placed, nothing rescheduled, even where a
    // working-day lag no longer fits on the calendar.
    for (const task of bundle.tasks) {
      const here = byId.get(ids.get(task.ref));
      assert.deepEqual([here.title, here.start_date, here.end_date], [task.title, task.start_date, task.end_date], task.title);
      assert.equal(here.parent_id ?? null, task.parent_ref ? ids.get(task.parent_ref) : null, task.title);
    }
    assert.equal(byId.get(ids.get('2')).status, 'done');
    assert.equal(byId.get(ids.get('3')).progress, 50);
    assert.equal(byId.get(ids.get('14')).is_milestone, true);
    assert.equal(byId.get(ids.get('2')).priority, 'urgent');
    const links = view.dependencies.map((d) => `${d.predecessor_id}>${d.successor_id} ${d.type} ${d.lag_days}`).sort();
    const expected = bundle.dependencies
      .map((d) => `${ids.get(d.predecessor_ref)}>${ids.get(d.successor_ref)} ${d.type} ${d.lag_days}`).sort();
    assert.deepEqual(links, expected);
  });

  await t.test('each task goes to someone of the project by name or address; the rest are in the notes', async () => {
    const view = (await ana('GET', `/api/projects/${projectId}/tasks`)).data;
    const byTitle = new Map(view.tasks.map((task) => [task.title, task]));
    const me = (await ana('GET', '/api/me')).data;
    const anaId = me.id ?? me.user?.id;
    // Ana and Luis: Ana, who is in the project; both named in the notes.
    assert.equal(byTitle.get('Survey the new office').assignee_id, anaId);
    assert.match(byTitle.get('Survey the new office').notes, /People in Project: Ana García, Luis Pérez$/);
    // Luis alone, who isn't: nobody, and his name in the notes.
    assert.equal(byTitle.get('Floor plan').assignee_id ?? null, null);
    assert.match(byTitle.get('Floor plan').notes, /People in Project: Luis Pérez$/);
    // Ana alone: hers, and nothing added.
    assert.equal(byTitle.get('Moving day').assignee_id, anaId);
    assert.equal(byTitle.get('Moving day').notes ?? null, null);
  });

  await t.test('the scheduler leaves imported dates alone: a reschedule is only a proposal', async () => {
    const before = (await ana('GET', `/api/projects/${projectId}/tasks`)).data.tasks.map((task) => [task.id, task.start_date, task.end_date]);
    await ana('POST', `/api/projects/${projectId}/reschedule`, { apply: false });
    const after = (await ana('GET', `/api/projects/${projectId}/tasks`)).data.tasks.map((task) => [task.id, task.start_date, task.end_date]);
    assert.deepEqual(after, before);
  });

  await t.test('the same file again brings nothing; a newer one only its new task and link', async () => {
    const again = await send({ ...whole, import_id: 'run-office-0002', dry_run: true });
    assert.deepEqual([again.data.project.id, again.data.project.created, again.data.counts.tasks, again.data.skipped.tasks],
      [projectId, false, 0, 12]);
    const newer = {
      ...whole,
      import_id: 'run-office-0003',
      tasks: [...whole.tasks, {
        ref: '15', parent_ref: '5', title: 'Hand back the keys', start_date: '2026-03-26', end_date: '2026-03-26',
        progress: 0, is_milestone: false, status: 'todo', priority: 'none',
      }],
      dependencies: [...whole.dependencies, { predecessor_ref: '12', successor_ref: '15', type: 'FS', lag_days: 0 }],
    };
    const res = await send(newer);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual([res.data.project.id, res.data.project.created, res.data.counts.tasks, res.data.counts.dependencies, res.data.skipped.tasks],
      [projectId, false, 1, 1, 12]);
    const view = (await ana('GET', `/api/projects/${projectId}/tasks`)).data;
    assert.equal(view.tasks.length, 13);
    assert.equal(view.dependencies.length, 9);
    const keys = view.tasks.find((task) => task.title === 'Hand back the keys');
    assert.equal(keys.parent_id, view.tasks.find((task) => task.title === 'Moving').id);
  });

  await t.test('a big project in pieces: phases across pieces, links with the last', async () => {
    const { bundle: site } = fixture('projectlibre-website');
    const pieces = piecesOf(site, 'run-site-00001', { maxTasks: 2 });
    assert.equal(pieces.length, 2);
    let id = null;
    for (const piece of pieces) {
      const res = await send(piece);
      assert.equal(res.status, 200, JSON.stringify(res.data));
      id ??= res.data.project.id;
      assert.equal(res.data.project.id, id);
    }
    const view = (await ana('GET', `/api/projects/${id}/tasks`)).data;
    assert.equal(view.tasks.length, 4);
    assert.equal(view.dependencies.length, 2);
    const phase = view.tasks.find((task) => task.title === 'Website');
    assert.ok(view.tasks.filter((task) => task.parent_id === phase.id).length === 2);
  });

  await t.test('a new project needs room in the plan; the dry run says so and the import is refused', async () => {
    for (let i = 0; i < 8; i += 1) await ana('POST', '/api/projects', { name: `Project ${i}` });
    const other = { ...whole, import_id: 'run-other-0001', project: { ...whole.project, ref: 'another-file-0001' } };
    const dry = await send({ ...other, dry_run: true });
    assert.deepEqual(dry.data.limits, { feature: 'projects.max', limit: 10, current: 10, needed: 1 });
    const res = await send(other);
    assert.equal(res.status, 402);
    assert.equal(res.data.error, 'plan_limit');
    assert.equal((await ana('GET', '/api/projects')).data.length, 10);
  });

  await t.test('a bundle out of shape is refused, saying where', async () => {
    const res = await send({ ...whole, import_id: 'run-bad-00001', tasks: [{ ...whole.tasks[0], due: '2026-01-01' }] });
    assert.equal(res.status, 400);
    assert.deepEqual([res.data.error, res.data.path], ['field_invalid', 'tasks[0].due']);
    const swapped = await send({ ...whole, import_id: 'run-bad-00002', tasks: [{ ...whole.tasks[1], start_date: '2026-03-05', end_date: '2026-03-01' }] });
    assert.equal(swapped.status, 400);
  });
});
